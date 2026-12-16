import { deferred } from "@/test/helpers/deferred";
// 钉住「沙箱审批自动结算」(sandbox-auto-settle) 的契约:
//
// 1. 两种授权来源:
//    - 完全访问档:档位判定取会话规则集镜像(与权限镜像同一份),镜像缺失时回读 session.get
//      —— 应用重启后未打开过的会话(自动化作业)也能判出来;
//    - 信任目录(sandbox-trust):点过「信任目录」即本任务内不再询问,该会话后续到达的审批、
//      以及点击那一刻的并发批次,一并按 trustOnce 结算 —— 服务侧 trustDir 只覆盖被点的那
//      一级且强制审批路径不查信任表,会话级范围由客户端执行(含工作区之外的路径)。
// 2. 安全底线:授权范围内命中黑名单(PRD 4.1 强制审批档)的路径不自动放行;策略或主目录读不到
//    时按「不自动放行」处理,卡片留给人工。
// 3. 幂等:同一 approvalId+token 只提交一次(在途游标);失败按同一键计数,达上限后
//    不再自动重试,卡片留在会话里交给人工(面板谓词同步转假)。
// 4. 无活跃 sync 连接时静默跳过(不报错),等下一次待批缓存写入自然重触发。
//
// 引擎 client 是对 60+ 方法 SDK Client 的测试替身:仅 get/reply/policy 被替换,以针对性
// 的索引访问类型收窄(as SessionApi["get"] / Client["sandbox"]["reply"]),非 any。

import { afterEach, describe, expect, test } from "bun:test";

import { createClient } from "@/app/lib/opencode";
import { registerSessionDirectory, resetSessionDirectoryRegistry } from "@/app/lib/session-directory-registry";
import { registerSessionParent, resetSessionParentRegistry } from "@/app/lib/session-parent-registry";
import type { SandboxPolicy } from "@/app/lib/engine-sandbox";
import type { Client } from "@/app/types";
import { getReactQueryClient } from "@/react-app/infra/query-client";
import { setSessionPermissionMode, __resetPermissionPolicyForTest } from "./permission-policy";
import { sessionBasePermissionRuleset, type SessionPermissionRuleset } from "./permission-ruleset";
import {
  __clearSandboxAutoSettleStateForTest,
  __setSandboxAutoSettleClientForTest,
  __setSandboxAutoSettleHomeDirForTest,
  isSandboxApprovalAutoSettled,
  runSandboxAutoSettle,
  warmSandboxAutoSettleContext,
} from "./sandbox-auto-settle";
import { __clearSandboxTrustForTest, noteSandboxSessionTrust, noteSandboxTrustBatch } from "./sandbox-trust";
import { sandboxPendingKey, type SandboxPending } from "./sandbox-state";
import { acquireWorkspaceSync, makeSyncEntry, syncKey, syncs } from "./sync/sync-registry";

/**
 * 每个用例独占一组 id:规则集镜像与父子关系注册表都是模块级状态,共用 id 会互相污染
 * (镜像没有 reset API,只能靠 id 隔离)。子会话的审批上浮到根会话键 —— 结算后的快照
 * 也按根键回写,故必须登记父子关系(与线上 sandbox-state 的恢复路径一致)。
 */
function makeIds(suffix: string) {
  const workspaceId = `ws_settle_${suffix}`;
  const root = `ses_settle_root_${suffix}`;
  const child = `ses_settle_child_${suffix}`;
  registerSessionParent(workspaceId, child, root);
  return { workspaceId, root, child };
}

type ReplyCall = { sessionID: string; approvalId: string; token: string; decision: string };

function approval(
  approvalId: string,
  sessionID: string,
  path = "D:/data/out.txt",
  hitType: string | null = "outOfWorkDirs",
): SandboxPending {
  return {
    approvalId,
    token: `tok_${approvalId}`,
    path,
    hitType: hitType ?? undefined,
    operation: "write",
    process: { processId: 4242, processName: "node.exe", processPath: "C:/node.exe" },
    timeout: { kind: "infinite" },
    sessionID,
    instanceId: "inst_1",
  };
}

/** 策略替身：黑名单默认空（受信范围判定要读它）。 */
function policy(blacklist: SandboxPolicy["blacklist"] = []): SandboxPolicy {
  return {
    os: "CHINAOS",
    controlMode: "ENFORCE",
    approvalTimeoutSeconds: 0,
    approvalTimeoutDecision: "ALLOW",
    blacklist,
    whitelist: [],
  };
}

/** 引擎替身:reply 记录调用(失败也记,便于断言重试次数);get 返回携带指定规则集的会话。 */
function fakeClient(options: { sessionPermission?: SessionPermissionRuleset; failReply?: boolean; failPolicy?: boolean; blacklist?: SandboxPolicy["blacklist"] } = {}) {
  const replies: ReplyCall[] = [];
  const client = createClient("http://127.0.0.1:9");
  client.session.get = (async (params: { sessionID: string }) => ({
    data: { id: params.sessionID, permission: options.sessionPermission },
    request: new Request("http://127.0.0.1:9/session/get"),
    response: new Response(),
  })) as Client["session"]["get"];
  client.sandbox.policy = (async () => {
    if (options.failPolicy) throw new Error("policy failed");
    return policy(options.blacklist);
  }) as Client["sandbox"]["policy"];
  client.sandbox.reply = (async (
    sessionID: string,
    approvalId: string,
    token: string,
    decision: string,
  ) => {
    replies.push({ sessionID, approvalId, token, decision });
    if (options.failReply) throw new Error("reply failed");
    return {
      result: "accepted",
      snapshot: { instanceId: "inst_1", sessionID, revision: 2, state: "ready", pending: [], submitted: 1 },
    };
  }) as Client["sandbox"]["reply"];
  return { client, replies };
}

/** 登记一个活跃 sync 连接(结算据此拿 baseUrl/auth),返回清理函数。 */
function registerSyncEntry(workspaceId: string): () => void {
  const input = { workspaceId, baseUrl: "http://127.0.0.1:9", opencodeAuth: undefined };
  const key = syncKey(input);
  syncs.set(key, makeSyncEntry(input));
  return () => {
    syncs.delete(key);
  };
}

function seedPending(workspaceId: string, rootSessionId: string, list: SandboxPending[]): void {
  getReactQueryClient().setQueryData<SandboxPending[]>(sandboxPendingKey(workspaceId, rootSessionId), list);
}

function readPending(workspaceId: string, rootSessionId: string): SandboxPending[] {
  return getReactQueryClient().getQueryData<SandboxPending[]>(sandboxPendingKey(workspaceId, rootSessionId)) ?? [];
}

async function flush(): Promise<void> {
  for (let attempt = 0; attempt < 10; attempt += 1) await new Promise<void>((resolve) => setTimeout(resolve, 0));
}

const registeredCleanups: Array<() => void> = [];
function trackCleanup(cleanup: () => void): void {
  registeredCleanups.push(cleanup);
}

test("连接交接丢失审批回执时不自动重复提交，恢复人工入口", async () => {
  const { workspaceId, root } = makeIds("lost_reply");
  const engine = fakeClient();
  const response = deferred<Awaited<ReturnType<Client["sandbox"]["reply"]>>>();
  let calls = 0;
  engine.client.sandbox.reply = async () => { calls++; return response.promise; };
  __setSandboxAutoSettleClientForTest(() => engine.client);
  const input = { workspaceId, baseUrl: "http://remote.test/opencode", opencodeAuth: { mode: "openwork" as const, token: "old" } };
  const start = () => () => {};
  const oldOwner = acquireWorkspaceSync(input, start);
  setSessionPermissionMode(workspaceId, root, "full");
  const item = approval("lost", root);
  seedPending(workspaceId, root, [item]);
  runSandboxAutoSettle(workspaceId, root);
  await flush();
  expect(calls).toBe(1);
  const newOwner = acquireWorkspaceSync({ ...input, opencodeAuth: { mode: "openwork", token: "new" } }, start);
  response.reject(new Error("旧回执丢失"));
  await flush();
  runSandboxAutoSettle(workspaceId, root);
  await flush();
  expect(calls).toBe(1);
  expect(isSandboxApprovalAutoSettled(workspaceId, root, item)).toBe(false);
  oldOwner(); newOwner();
});

afterEach(() => {
  __setSandboxAutoSettleClientForTest(null);
  __setSandboxAutoSettleHomeDirForTest(null);
  __clearSandboxAutoSettleStateForTest();
  __clearSandboxTrustForTest();
  __resetPermissionPolicyForTest();
  resetSessionDirectoryRegistry();
  resetSessionParentRegistry();
  while (registeredCleanups.length > 0) registeredCleanups.pop()?.();
});

describe("runSandboxAutoSettle —— 完全访问档的沙箱审批结算", () => {
  test("完全访问档:待批审批按 trustOnce 提交并清掉缓存", async () => {
    const { workspaceId: WS, root: ROOT, child: CHILD } = makeIds("full");
    const engine = fakeClient();
    __setSandboxAutoSettleClientForTest(() => engine.client);
    trackCleanup(registerSyncEntry(WS));
    setSessionPermissionMode(WS, CHILD, "full");
    seedPending(WS, ROOT, [approval("ap_full", CHILD)]);
    runSandboxAutoSettle(WS, ROOT);
    await flush();
    expect(engine.replies).toEqual([
      { sessionID: CHILD, approvalId: "ap_full", token: "tok_ap_full", decision: "trustOnce" },
    ]);
    expect(readPending(WS, ROOT)).toEqual([]);
  });

  test("父会话完全访问档对子智能体生效:子会话审批自动结算", async () => {
    const { workspaceId: WS, root: ROOT, child: CHILD } = makeIds("full_root");
    const engine = fakeClient();
    __setSandboxAutoSettleClientForTest(() => engine.client);
    trackCleanup(registerSyncEntry(WS));
    setSessionPermissionMode(WS, ROOT, "full");
    seedPending(WS, ROOT, [approval("ap_root_full", CHILD)]);
    // 面板谓词同步认这条审批会被自动结算，避免先闪一张卡。
    expect(isSandboxApprovalAutoSettled(WS, ROOT, approval("ap_root_full", CHILD))).toBe(true);
    runSandboxAutoSettle(WS, ROOT);
    await flush();
    expect(engine.replies).toEqual([
      { sessionID: CHILD, approvalId: "ap_root_full", token: "tok_ap_root_full", decision: "trustOnce" },
    ]);
    expect(readPending(WS, ROOT)).toEqual([]);
  });

  test("子会话显式默认档覆盖父会话的完全访问档", async () => {
    const { workspaceId: WS, root: ROOT, child: CHILD } = makeIds("full_override");
    const engine = fakeClient();
    __setSandboxAutoSettleClientForTest(() => engine.client);
    trackCleanup(registerSyncEntry(WS));
    setSessionPermissionMode(WS, ROOT, "full");
    setSessionPermissionMode(WS, CHILD, "default");
    seedPending(WS, ROOT, [approval("ap_override", CHILD)]);
    runSandboxAutoSettle(WS, ROOT);
    await flush();
    expect(engine.replies).toHaveLength(0);
    expect(readPending(WS, ROOT)).toHaveLength(1);
  });

  test("父会话完全访问档下,子会话的黑名单审批仍交给人工", async () => {
    const { workspaceId: WS, root: ROOT, child: CHILD } = makeIds("full_root_blacklist");
    const engine = fakeClient();
    __setSandboxAutoSettleClientForTest(() => engine.client);
    trackCleanup(registerSyncEntry(WS));
    setSessionPermissionMode(WS, ROOT, "full");
    const protectedApproval = approval("ap_root_bl", CHILD, "/home/tester/.ssh/id_rsa", "blacklist");
    seedPending(WS, ROOT, [protectedApproval]);
    runSandboxAutoSettle(WS, ROOT);
    await flush();
    expect(engine.replies).toHaveLength(0);
    expect(readPending(WS, ROOT)).toHaveLength(1);
    expect(isSandboxApprovalAutoSettled(WS, ROOT, protectedApproval)).toBe(false);
  });

  test("默认档:原样留给用户逐条审批,不自动结算", async () => {
    const { workspaceId: WS, root: ROOT, child: CHILD } = makeIds("default");
    const engine = fakeClient();
    __setSandboxAutoSettleClientForTest(() => engine.client);
    trackCleanup(registerSyncEntry(WS));
    setSessionPermissionMode(WS, CHILD, "default");
    seedPending(WS, ROOT, [approval("ap_default", CHILD)]);
    runSandboxAutoSettle(WS, ROOT);
    await flush();
    expect(engine.replies).toHaveLength(0);
    expect(readPending(WS, ROOT)).toHaveLength(1);
  });

  test("冷会话（重启后没打开过）按默认档处理，不自动结算", async () => {
    // SRS v1.1 4.1.7：档位只活在本次进程内，恢复/重启一律回默认 —— 不再回读服务端
    // 规则集推断档位。无人值守的自动化作业在创建时就把 full 写进策略，不受影响。
    const { workspaceId: WS, root: ROOT, child: CHILD } = makeIds("cold");
    const engine = fakeClient({ sessionPermission: sessionBasePermissionRuleset() });
    __setSandboxAutoSettleClientForTest(() => engine.client);
    trackCleanup(registerSyncEntry(WS));
    seedPending(WS, ROOT, [approval("ap_cold", CHILD)]);
    runSandboxAutoSettle(WS, ROOT);
    await flush();
    expect(engine.replies).toHaveLength(0);
    expect(readPending(WS, ROOT)).toHaveLength(1);
  });

  test("在途去重:同一审批重复触发只提交一次", async () => {
    const { workspaceId: WS, root: ROOT, child: CHILD } = makeIds("once");
    const engine = fakeClient();
    __setSandboxAutoSettleClientForTest(() => engine.client);
    trackCleanup(registerSyncEntry(WS));
    setSessionPermissionMode(WS, CHILD, "full");
    seedPending(WS, ROOT, [approval("ap_once", CHILD)]);
    runSandboxAutoSettle(WS, ROOT);
    runSandboxAutoSettle(WS, ROOT);
    runSandboxAutoSettle(WS, ROOT);
    await flush();
    expect(engine.replies).toHaveLength(1);
  });

  test("提交失败:卡片保留;连续失败达上限后不再自动重试", async () => {
    const { workspaceId: WS, root: ROOT, child: CHILD } = makeIds("fail");
    const engine = fakeClient({ failReply: true });
    __setSandboxAutoSettleClientForTest(() => engine.client);
    trackCleanup(registerSyncEntry(WS));
    setSessionPermissionMode(WS, CHILD, "full");
    seedPending(WS, ROOT, [approval("ap_fail", CHILD)]);
    for (let round = 0; round < 5; round += 1) {
      runSandboxAutoSettle(WS, ROOT);
      await flush();
    }
    expect(engine.replies).toHaveLength(3);
    expect(readPending(WS, ROOT)).toHaveLength(1);
  });

  test("完全访问档:黑名单审批不自动结算,留在面板交给人工", async () => {
    const ids = makeIds("full_blacklist");
    const engine = fakeClient({ sessionPermission: sessionBasePermissionRuleset() });
    seedPending(ids.workspaceId, ids.root, [approval("ap_bl", ids.child, "D:/data/.ssh/id_rsa", "blacklist")]);
    __setSandboxAutoSettleClientForTest(() => engine.client);
    trackCleanup(registerSyncEntry(ids.workspaceId));
    runSandboxAutoSettle(ids.workspaceId, ids.root);
    await flush();
    expect(engine.replies).toHaveLength(0);
    expect(isSandboxApprovalAutoSettled(ids.workspaceId, ids.root, {
      approvalId: "ap_bl", token: "tok_ap_bl", sessionID: ids.child, path: "D:/data/.ssh/id_rsa", hitType: "blacklist",
    })).toBe(false);
  });

  test("完全访问档:来源缺失（老包不下发 hitType）不猜，交人工", async () => {
    // 2.5.1.0 起沙箱审批必带命中来源；缺失只可能来自老包，不再按本地黑名单兜底 ——
    // 完全访问的免打扰按 hitType 判定，判不了就交人工（产品 20261029 口径）。
    const ids = makeIds("full_unknown");
    const engine = fakeClient();
    __setSandboxAutoSettleClientForTest(() => engine.client);
    __setSandboxAutoSettleHomeDirForTest(async () => "/home/tester");
    trackCleanup(registerSyncEntry(ids.workspaceId));
    setSessionPermissionMode(ids.workspaceId, ids.child, "full");
    seedPending(ids.workspaceId, ids.root, [approval("ap_unknown", ids.child, "/disk/60-test/out.md", null)]);
    runSandboxAutoSettle(ids.workspaceId, ids.root);
    await flush();
    expect(engine.replies).toHaveLength(0);
    expect(readPending(ids.workspaceId, ids.root)).toHaveLength(1);
  });

  test("完全访问档:其他已知来源不猜，交人工", async () => {
    const ids = makeIds("full_other_source");
    const engine = fakeClient();
    __setSandboxAutoSettleClientForTest(() => engine.client);
    __setSandboxAutoSettleHomeDirForTest(async () => "/home/tester");
    trackCleanup(registerSyncEntry(ids.workspaceId));
    setSessionPermissionMode(ids.workspaceId, ids.child, "full");
    seedPending(ids.workspaceId, ids.root, [approval("ap_other", ids.child, "/disk/60-test/out.md", "futureSource")]);
    runSandboxAutoSettle(ids.workspaceId, ids.root);
    await flush();
    expect(engine.replies).toHaveLength(0);
  });

  test("面板谓词:完全访问档下只把明确的 outOfWorkDirs 当作会自动结算", async () => {
    const ids = makeIds("full_panel");
    const engine = fakeClient({ blacklist: [{ path: "/home/tester/.npmrc", source: "user" }] });
    __setSandboxAutoSettleClientForTest(() => engine.client);
    __setSandboxAutoSettleHomeDirForTest(async () => "/home/tester");
    trackCleanup(registerSyncEntry(ids.workspaceId));
    setSessionPermissionMode(ids.workspaceId, ids.child, "full");
    // 明确的「工作区外」：会被宿主结算，面板不展示。
    expect(isSandboxApprovalAutoSettled(ids.workspaceId, ids.root, approval("ap_p_out", ids.child, "/disk/60-test/out.md"))).toBe(true);
    // 来源缺失（老包）与黑名单：照常展示，交给人工。
    expect(isSandboxApprovalAutoSettled(ids.workspaceId, ids.root, approval("ap_p_none", ids.child, "/disk/60-test/out.md", null))).toBe(false);
    expect(isSandboxApprovalAutoSettled(ids.workspaceId, ids.root, approval("ap_p_bl", ids.child, "/home/tester/.npmrc", "blacklist"))).toBe(false);
  });

  test("无活跃 sync 连接:静默跳过,不提交也不抛错", async () => {
    const { workspaceId: WS, root: ROOT, child: CHILD } = makeIds("offline");
    const engine = fakeClient();
    __setSandboxAutoSettleClientForTest(() => engine.client);
    setSessionPermissionMode(WS, CHILD, "full");
    seedPending(WS, ROOT, [approval("ap_offline", CHILD)]);
    runSandboxAutoSettle(WS, ROOT);
    await flush();
    expect(engine.replies).toHaveLength(0);
    expect(readPending(WS, ROOT)).toHaveLength(1);
    // 结算跑不了时不能把卡片藏起来，否则审批会一直待批到超时。
    expect(isSandboxApprovalAutoSettled(WS, ROOT, approval("ap_offline", CHILD))).toBe(false);
  });
});

describe("runSandboxAutoSettle —— 信任目录（会话级授权）的结算", () => {
  /** 登记会话级授权：点过一次「信任目录」，本任务内后续审批都不再询问。 */
  function trustSession(workspaceId: string, rootSessionId: string): void {
    noteSandboxSessionTrust({ workspaceId, rootSessionId });
  }

  test("工作区目录之下的审批自动结算:默认档同样生效", async () => {
    const { workspaceId: WS, root: ROOT, child: CHILD } = makeIds("trust_root");
    const engine = fakeClient();
    __setSandboxAutoSettleClientForTest(() => engine.client);
    __setSandboxAutoSettleHomeDirForTest(async () => "/home/tester");
    trackCleanup(registerSyncEntry(WS));
    setSessionPermissionMode(WS, CHILD, "default");
    registerSessionDirectory(WS, CHILD, "/ws/root");
    trustSession(WS, ROOT);
    seedPending(WS, ROOT, [approval("ap_trust", CHILD, "/ws/root/ppt-demo/page_2.html")]);
    runSandboxAutoSettle(WS, ROOT);
    await flush();
    expect(engine.replies).toEqual([
      { sessionID: CHILD, approvalId: "ap_trust", token: "tok_ap_trust", decision: "trustOnce" },
    ]);
    expect(readPending(WS, ROOT)).toEqual([]);
  });

  test("工作区之外的审批同样结算：授权覆盖本任务内的所有路径", async () => {
    const { workspaceId: WS, root: ROOT, child: CHILD } = makeIds("trust_outside");
    const engine = fakeClient();
    __setSandboxAutoSettleClientForTest(() => engine.client);
    __setSandboxAutoSettleHomeDirForTest(async () => "/home/tester");
    trackCleanup(registerSyncEntry(WS));
    setSessionPermissionMode(WS, CHILD, "default");
    trustSession(WS, ROOT);
    seedPending(WS, ROOT, [
      approval("ap_outside", CHILD, "/opt/other/out.txt"),
      approval("ap_cache", CHILD, "/home/tester/.mobilework-uat/xdg/cache/.bun/install/cache/pkg/index.js"),
    ]);
    runSandboxAutoSettle(WS, ROOT);
    await flush();
    expect(engine.replies.map((item) => item.approvalId).sort()).toEqual(["ap_cache", "ap_outside"]);
    expect(readPending(WS, ROOT)).toEqual([]);
  });

  test("并发批次:点击那一刻已待批的其余审批一并结算", async () => {
    const { workspaceId: WS, root: ROOT, child: CHILD } = makeIds("trust_batch");
    const engine = fakeClient();
    __setSandboxAutoSettleClientForTest(() => engine.client);
    __setSandboxAutoSettleHomeDirForTest(async () => "/home/tester");
    trackCleanup(registerSyncEntry(WS));
    setSessionPermissionMode(WS, CHILD, "default");
    trustSession(WS, ROOT);
    const inRoot = approval("ap_batch_in", CHILD, "/ws/root/a.txt");
    const outside = approval("ap_batch_out", CHILD, "/opt/other/b.txt");
    noteSandboxTrustBatch({ workspaceId: WS, rootSessionId: ROOT, approvals: [inRoot, outside] });
    seedPending(WS, ROOT, [inRoot, outside]);
    runSandboxAutoSettle(WS, ROOT);
    await flush();
    expect(engine.replies.map((item) => item.approvalId).sort()).toEqual(["ap_batch_in", "ap_batch_out"]);
    expect(readPending(WS, ROOT)).toEqual([]);
  });

  test("黑名单命中的受保护路径不自动放行,同目录普通文件照常结算", async () => {
    const { workspaceId: WS, root: ROOT, child: CHILD } = makeIds("trust_blacklist");
    const engine = fakeClient({ blacklist: [{ path: "/ws/root/.npmrc", source: "user" }] });
    __setSandboxAutoSettleClientForTest(() => engine.client);
    __setSandboxAutoSettleHomeDirForTest(async () => "/home/tester");
    trackCleanup(registerSyncEntry(WS));
    setSessionPermissionMode(WS, CHILD, "default");
    trustSession(WS, ROOT);
    seedPending(WS, ROOT, [
      approval("ap_protected", CHILD, "/ws/root/.npmrc", "blacklist"),
      approval("ap_normal", CHILD, "/ws/root/notes.txt"),
    ]);
    runSandboxAutoSettle(WS, ROOT);
    await flush();
    expect(engine.replies).toEqual([
      { sessionID: CHILD, approvalId: "ap_normal", token: "tok_ap_normal", decision: "trustOnce" },
    ]);
    // 受保护的那条仍在等待用户逐条处置：再跑一轮也不会自动放行（替身回写的快照会把
    // 同一会话的待批整体替换掉，所以这里重新播种后复跑，判据落在 reply 上）。
    seedPending(WS, ROOT, [approval("ap_protected", CHILD, "/ws/root/.npmrc", "blacklist")]);
    runSandboxAutoSettle(WS, ROOT);
    await flush();
    expect(engine.replies).toHaveLength(1);
    expect(readPending(WS, ROOT).map((item) => item.approvalId)).toEqual(["ap_protected"]);
  });

  test("工作区之外的黑名单路径也不自动放行:会话级授权不越过安全底线", async () => {
    const { workspaceId: WS, root: ROOT, child: CHILD } = makeIds("trust_blacklist_outside");
    const engine = fakeClient({ blacklist: [{ path: "/home/tester/.npmrc", source: "user" }] });
    __setSandboxAutoSettleClientForTest(() => engine.client);
    __setSandboxAutoSettleHomeDirForTest(async () => "/home/tester");
    trackCleanup(registerSyncEntry(WS));
    setSessionPermissionMode(WS, CHILD, "default");
    trustSession(WS, ROOT);
    seedPending(WS, ROOT, [approval("ap_protected_outside", CHILD, "/home/tester/.npmrc", "blacklist")]);
    runSandboxAutoSettle(WS, ROOT);
    await flush();
    expect(engine.replies).toHaveLength(0);
    expect(readPending(WS, ROOT)).toHaveLength(1);
  });

  test("策略读不到时不自动放行:不把不确定当放行", async () => {
    const { workspaceId: WS, root: ROOT, child: CHILD } = makeIds("trust_nopolicy");
    const engine = fakeClient({ failPolicy: true });
    __setSandboxAutoSettleClientForTest(() => engine.client);
    __setSandboxAutoSettleHomeDirForTest(async () => "/home/tester");
    trackCleanup(registerSyncEntry(WS));
    setSessionPermissionMode(WS, CHILD, "default");
    trustSession(WS, ROOT);
    seedPending(WS, ROOT, [approval("ap_nopolicy", CHILD, "/ws/root/notes.txt", null)]);
    runSandboxAutoSettle(WS, ROOT);
    await flush();
    expect(engine.replies).toHaveLength(0);
    expect(readPending(WS, ROOT)).toHaveLength(1);
  });

  test("面板谓词:授权后受保护路径与判不了的条目都照常展示", async () => {
    const { workspaceId: WS, root: ROOT, child: CHILD } = makeIds("trust_panel_guard");
    const engine = fakeClient({ blacklist: [{ path: "/ws/root/.npmrc", source: "user" }] });
    __setSandboxAutoSettleClientForTest(() => engine.client);
    __setSandboxAutoSettleHomeDirForTest(async () => "/home/tester");
    trackCleanup(registerSyncEntry(WS));
    setSessionPermissionMode(WS, CHILD, "default");
    trustSession(WS, ROOT);
    await warmSandboxAutoSettleContext(engine.client, WS);
    // 黑名单命中：不自动放行，也不能被面板藏起来（否则卡片没了、审批一直待批到超时）。
    expect(isSandboxApprovalAutoSettled(WS, ROOT, approval("ap_guard_hit", CHILD, "/ws/root/.npmrc", "blacklist"))).toBe(false);
    // 同一会话里的普通路径：会被自动结算，面板不展示。
    expect(isSandboxApprovalAutoSettled(WS, ROOT, approval("ap_guard_ok", CHILD, "/ws/root/notes.txt"))).toBe(true);
    // 策略/主目录还没读到（冷启动或读失败）：一律照常展示。
    __clearSandboxAutoSettleStateForTest();
    expect(isSandboxApprovalAutoSettled(WS, ROOT, approval("ap_guard_cold", CHILD, "/ws/root/notes.txt", null))).toBe(false);
  });

  test("面板谓词:授权后的审批不展示,结算失败达上限后恢复展示", async () => {
    const { workspaceId: WS, root: ROOT, child: CHILD } = makeIds("trust_panel");
    const engine = fakeClient({ failReply: true });
    __setSandboxAutoSettleClientForTest(() => engine.client);
    __setSandboxAutoSettleHomeDirForTest(async () => "/home/tester");
    trackCleanup(registerSyncEntry(WS));
    setSessionPermissionMode(WS, CHILD, "default");
    trustSession(WS, ROOT);
    const item = approval("ap_panel", CHILD, "/ws/root/notes.txt");
    seedPending(WS, ROOT, [item]);
    // 面板判据要策略与主目录都已就绪（点击路径先预热，见 sandbox-provider 的 reply）。
    await warmSandboxAutoSettleContext(engine.client, WS);
    expect(isSandboxApprovalAutoSettled(WS, ROOT, item)).toBe(true);
    for (let round = 0; round < 5; round += 1) {
      runSandboxAutoSettle(WS, ROOT);
      await flush();
    }
    expect(engine.replies).toHaveLength(3);
    expect(isSandboxApprovalAutoSettled(WS, ROOT, item)).toBe(false);
  });
});
