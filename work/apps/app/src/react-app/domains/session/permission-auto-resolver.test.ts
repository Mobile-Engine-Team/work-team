/**
 * 后台自动应答执行器契约（SRS v1.1 4.1.5）：
 *
 * 1. L0/L1 恒自动放行（默认档与完全访问档一致）；L2 只在完全访问或已授权同类别时
 *    放行；完全访问档下 L2/L3 都自动放行（产品 20261027 确认），L3 也可被会话授权覆盖。
 * 2. 引擎规则里的显式 deny 优先于任何自动放行。
 * 3. 可靠性语义与旧版一致：在途去重、真失败退回手动弹窗、无连接静默跳过、
 *    缓存写入即触发（不看选中态）。
 */
import { createServer } from "node:http";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, test } from "bun:test";

import type { PendingPermission } from "@/app/types";
import {
  registerSessionDirectory,
  resetSessionDirectoryRegistry,
} from "@/app/lib/session-directory-registry";
import {
  registerSessionParent,
  resetSessionParentRegistry,
} from "@/app/lib/session-parent-registry";
import { getReactQueryClient } from "@/react-app/infra/query-client";
import {
  __clearPermissionAutoResolveStateForTest,
  __setPermissionAutoResolveReplyForTest,
  autoResolveFailedPermissions,
  ensurePermissionAutoResolverStarted,
  isAutoResolvingPermission,
  runPermissionAutoResolveForSession,
  type AutoResolveReplyFn,
} from "./permission-auto-resolver";
import { __resetPermissionDecisionLogForTest, listPermissionDecisions } from "./permission-decision-log";
import { __resetPermissionObservationForTest } from "./permission-observation";
import {
  __resetPermissionPolicyForTest,
  getSessionGrants,
  grantSessionCategory,
  setSessionPermissionMode,
} from "./permission-policy";
import { __resetSessionRulesetCacheForTest, setCachedSessionRuleset } from "./permission-session-rules";
import { makeSyncEntry, syncKey, syncs } from "./sync/sync-registry";
import { permissionKey } from "./sync/sync-types";

let server: ReturnType<typeof createServer>;
let contractUrl = "";
beforeAll(async () => {
  server = createServer((_req, res) => {
    res.writeHead(200, { "Content-Type": "application/json" });
    res.end(JSON.stringify({ instanceId: "i", supported: true, enabled: false, effective: false, connection: { state: "unavailable", epoch: 0 }, exceptions: [] }));
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("测试HTTP服务未监听");
  contractUrl = `http://127.0.0.1:${address.port}`;
});
afterAll(async () => {
  await new Promise<void>((resolve, reject) => {
    server.close((error) => (error ? reject(error) : resolve()));
    server.closeAllConnections();
  });
});

let pendingSeq = 0;
const createdPendingIds = new Set<string>();
function pending(
  id: string,
  permission: string,
  sessionID: string,
  metadata: Record<string, unknown> = {},
  patterns: string[] = [],
): PendingPermission {
  createdPendingIds.add(id);
  pendingSeq += 1;
  return {
    id,
    sessionID,
    permission,
    patterns,
    metadata,
    always: [],
    receivedAt: pendingSeq,
    tool: { messageID: `msg_${id}`, callID: `call_${id}` },
  };
}

const flushMicrotasks = async () => {
  for (let attempt = 0; attempt < 200; attempt += 1) {
    await new Promise<void>((resolve) => setTimeout(resolve, 10));
    if (![...createdPendingIds].some(isAutoResolvingPermission)) return;
  }
  throw new Error("后台权限应答未在两秒内完成");
};

const cleanups: Array<() => void> = [];
function registerSyncEntry(workspaceId: string): () => void {
  const input = { workspaceId, baseUrl: contractUrl, opencodeAuth: undefined };
  const key = syncKey(input);
  syncs.set(key, makeSyncEntry(input));
  return () => syncs.delete(key);
}

type ReplyCall = { requestID: string; reply: string };
function recordingReply(calls: ReplyCall[], options: { fail?: boolean } = {}): AutoResolveReplyFn {
  return async (base) => {
    calls.push({ requestID: base.requestID, reply: base.reply });
    if (options.fail) throw new Error("engine unreachable");
    base.drop();
  };
}

function seed(workspaceId: string, sessionId: string, list: PendingPermission[]): void {
  getReactQueryClient().setQueryData<PendingPermission[]>(permissionKey(workspaceId, sessionId), list);
}
function read(workspaceId: string, sessionId: string): PendingPermission[] {
  return getReactQueryClient().getQueryData<PendingPermission[]>(permissionKey(workspaceId, sessionId)) ?? [];
}

beforeEach(() => {
  __resetPermissionPolicyForTest();
  __resetPermissionObservationForTest();
  __resetPermissionDecisionLogForTest();
  __resetSessionRulesetCacheForTest();
});
afterEach(() => {
  __setPermissionAutoResolveReplyForTest(null);
  __clearPermissionAutoResolveStateForTest();
  resetSessionDirectoryRegistry();
  resetSessionParentRegistry();
  while (cleanups.length > 0) cleanups.pop()?.();
});

describe("等级 → 处置", () => {
  test("L0 只读命令自动放行并记录 L0", async () => {
    const WS = "ws_level_l0";
    const SES = "ses_level_l0";
    const calls: ReplyCall[] = [];
    __setPermissionAutoResolveReplyForTest(recordingReply(calls));
    setSessionPermissionMode(WS, SES, "default");
    const ls = pending("p_l0", "bash", SES, { command: "ls -la" });
    seed(WS, SES, [ls]);
    cleanups.push(registerSyncEntry(WS));

    runPermissionAutoResolveForSession(WS, SES, recordingReply(calls));
    await flushMicrotasks();

    expect(calls).toEqual([{ requestID: ls.id, reply: "once" }]);
    expect(read(WS, SES)).toEqual([]);
    const records = listPermissionDecisions(SES);
    expect(records).toHaveLength(1);
    expect(records[0]).toMatchObject({ level: "L0", disposition: "auto", permission: "bash" });
  });

  test("L1 空间内新增自动放行并记录 L1", async () => {
    const WS = "ws_level_l1";
    const SES = "ses_level_l1";
    const calls: ReplyCall[] = [];
    __setPermissionAutoResolveReplyForTest(recordingReply(calls));
    registerSessionDirectory(WS, SES, "/home/me/workspace");
    const mkdir = pending("p_l1", "bash", SES, { command: "mkdir -p src/components" });
    seed(WS, SES, [mkdir]);
    cleanups.push(registerSyncEntry(WS));

    runPermissionAutoResolveForSession(WS, SES, recordingReply(calls));
    await flushMicrotasks();

    expect(calls).toHaveLength(1);
    expect(listPermissionDecisions(SES)[0]).toMatchObject({ level: "L1", reason: "workspace_create" });
  });

  test("L2 默认档不自动放行；完全访问档自动放行", async () => {
    const WS = "ws_level_l2";
    const SES = "ses_level_l2";
    const calls: ReplyCall[] = [];
    __setPermissionAutoResolveReplyForTest(recordingReply(calls));
    registerSessionDirectory(WS, SES, "/home/me/workspace");
    const install = pending("p_l2", "bash", SES, { command: "node scripts/gen.js" });
    seed(WS, SES, [install]);
    cleanups.push(registerSyncEntry(WS));

    runPermissionAutoResolveForSession(WS, SES, recordingReply(calls));
    await flushMicrotasks();
    expect(calls).toHaveLength(0);
    expect(read(WS, SES)).toHaveLength(1);

    setSessionPermissionMode(WS, SES, "full");
    runPermissionAutoResolveForSession(WS, SES, recordingReply(calls));
    await flushMicrotasks();
    expect(calls).toHaveLength(1);
    expect(listPermissionDecisions(SES)[0]).toMatchObject({ level: "L2", autoReason: "full_mode" });
  });

  test("完全访问档不再弹 L3（产品 20261027 确认）", async () => {
    const WS = "ws_level_l3";
    const SES = "ses_level_l3";
    const calls: ReplyCall[] = [];
    __setPermissionAutoResolveReplyForTest(recordingReply(calls));
    setSessionPermissionMode(WS, SES, "full");
    const remove = pending("p_l3", "bash", SES, { command: "rm -rf /var/data" });
    seed(WS, SES, [remove]);
    cleanups.push(registerSyncEntry(WS));

    runPermissionAutoResolveForSession(WS, SES, recordingReply(calls));
    await flushMicrotasks();

    expect(calls).toEqual([{ requestID: remove.id, reply: "once" }]);
    expect(read(WS, SES)).toEqual([]);
    expect(listPermissionDecisions(SES)[0]).toMatchObject({ level: "L3", autoReason: "full_mode" });
  });

  test("L3 也可以「在会话期间允许」，同类别后续自动放行", async () => {
    const WS = "ws_grant_l3";
    const SES = "ses_grant_l3";
    const calls: ReplyCall[] = [];
    __setPermissionAutoResolveReplyForTest(recordingReply(calls));
    registerSessionDirectory(WS, SES, "/home/me/workspace");
    const first = pending("p_l3_a", "bash", SES, { command: "rm -rf /var/data" });
    const second = pending("p_l3_b", "bash", SES, { command: "rm -rf /var/log" });
    seed(WS, SES, [first, second]);
    cleanups.push(registerSyncEntry(WS));

    const { classifyPermissionRequest } = await import("./permission-decision");
    const decision = classifyPermissionRequest(first, { workspaceRoot: "/home/me/workspace" });
    expect(decision.level).toBe("L3");
    expect(
      grantSessionCategory(WS, SES, { level: decision.level, categoryKey: decision.categoryKey }),
    ).toBe(true);

    runPermissionAutoResolveForSession(WS, SES, recordingReply(calls));
    await flushMicrotasks();

    expect(calls.map((call) => call.requestID)).toEqual([first.id, second.id]);
  });

  test("L2 授权只覆盖同类别；不同类别仍需确认", async () => {
    const WS = "ws_grant";
    const SES = "ses_grant";
    const calls: ReplyCall[] = [];
    __setPermissionAutoResolveReplyForTest(recordingReply(calls));
    registerSessionDirectory(WS, SES, "/home/me/workspace");
    const install = pending("p_g1", "bash", SES, { command: "node scripts/gen.js" });
    const httpServer = pending("p_g2", "bash", SES, { command: "killall Finder" });
    seed(WS, SES, [install, httpServer]);
    cleanups.push(registerSyncEntry(WS));

    const { classifyPermissionRequest } = await import("./permission-decision");
    const decision = classifyPermissionRequest(install, { workspaceRoot: "/home/me/workspace" });
    expect(grantSessionCategory(WS, SES, { level: decision.level, categoryKey: decision.categoryKey })).toBe(true);
    expect([...getSessionGrants(WS, SES)]).toEqual([decision.categoryKey]);

    runPermissionAutoResolveForSession(WS, SES, recordingReply(calls));
    await flushMicrotasks();

    expect(calls.map((call) => call.requestID)).toEqual([install.id]);
  });

  test("父会话完全访问档对子智能体生效：子会话请求自动放行", async () => {
    const WS = "ws_subagent";
    const ROOT_SES = "ses_subagent_root";
    const CHILD_SES = "ses_subagent_child";
    const calls: ReplyCall[] = [];
    __setPermissionAutoResolveReplyForTest(recordingReply(calls));
    registerSessionDirectory(WS, ROOT_SES, "/home/me/workspace");
    registerSessionParent(WS, CHILD_SES, ROOT_SES);
    const childRequest = pending("p_child", "bash", CHILD_SES, { command: "node scripts/gen.js" });
    // 请求上浮到根会话缓存展示，但归属仍是子会话。
    seed(WS, ROOT_SES, [childRequest]);
    cleanups.push(registerSyncEntry(WS));

    setSessionPermissionMode(WS, ROOT_SES, "full");
    runPermissionAutoResolveForSession(WS, ROOT_SES, recordingReply(calls));
    await flushMicrotasks();

    expect(calls.map((call) => call.requestID)).toEqual([childRequest.id]);
    expect(read(WS, ROOT_SES)).toEqual([]);
    expect(listPermissionDecisions(ROOT_SES)[0]).toMatchObject({
      level: "L2",
      disposition: "auto",
      autoReason: "full_mode",
      mode: "full",
      originSessionId: CHILD_SES,
    });
  });

  test("子会话自己的显式档位优先于父会话（可单独切回默认档）", async () => {
    const WS = "ws_subagent_override";
    const ROOT_SES = "ses_subagent_override_root";
    const CHILD_SES = "ses_subagent_override_child";
    const calls: ReplyCall[] = [];
    __setPermissionAutoResolveReplyForTest(recordingReply(calls));
    registerSessionDirectory(WS, ROOT_SES, "/home/me/workspace");
    registerSessionParent(WS, CHILD_SES, ROOT_SES);
    const childRequest = pending("p_child_override", "bash", CHILD_SES, {
      command: "node scripts/gen.js",
    });
    seed(WS, ROOT_SES, [childRequest]);
    cleanups.push(registerSyncEntry(WS));

    setSessionPermissionMode(WS, ROOT_SES, "full");
    setSessionPermissionMode(WS, CHILD_SES, "default");
    runPermissionAutoResolveForSession(WS, ROOT_SES, recordingReply(calls));
    await flushMicrotasks();
    expect(calls).toHaveLength(0);

    setSessionPermissionMode(WS, CHILD_SES, "full");
    runPermissionAutoResolveForSession(WS, ROOT_SES, recordingReply(calls));
    await flushMicrotasks();
    expect(calls.map((call) => call.requestID)).toEqual([childRequest.id]);
  });

  test("父链尚未登记时按缓存键会话（根）的档位兜底", async () => {
    // 父子关系靠 session.updated 灌入，重连/竞态下可能暂时缺失；请求既然写在
    // 根会话缓存键下，就不能因为缺一条父链让完全访问当场失效。
    const WS = "ws_subagent_no_parent";
    const ROOT_SES = "ses_subagent_no_parent_root";
    const CHILD_SES = "ses_subagent_no_parent_child";
    const calls: ReplyCall[] = [];
    __setPermissionAutoResolveReplyForTest(recordingReply(calls));
    registerSessionDirectory(WS, ROOT_SES, "/home/me/workspace");
    const childRequest = pending("p_no_parent", "bash", CHILD_SES, { command: "node scripts/gen.js" });
    seed(WS, ROOT_SES, [childRequest]);
    cleanups.push(registerSyncEntry(WS));

    setSessionPermissionMode(WS, ROOT_SES, "full");
    runPermissionAutoResolveForSession(WS, ROOT_SES, recordingReply(calls));
    await flushMicrotasks();

    expect(calls.map((call) => call.requestID)).toEqual([childRequest.id]);
  });

  test("父会话的会话级授权仍不向子智能体传播（SRS 4.1.13）", async () => {
    const WS = "ws_subagent_grant";
    const ROOT_SES = "ses_subagent_grant_root";
    const CHILD_SES = "ses_subagent_grant_child";
    const calls: ReplyCall[] = [];
    __setPermissionAutoResolveReplyForTest(recordingReply(calls));
    registerSessionDirectory(WS, ROOT_SES, "/home/me/workspace");
    registerSessionParent(WS, CHILD_SES, ROOT_SES);
    const childRequest = pending("p_child_grant", "bash", CHILD_SES, {
      command: "node scripts/gen.js",
    });
    seed(WS, ROOT_SES, [childRequest]);
    cleanups.push(registerSyncEntry(WS));

    const { classifyPermissionRequest } = await import("./permission-decision");
    const decision = classifyPermissionRequest(childRequest, {
      workspaceRoot: "/home/me/workspace",
    });
    expect(
      grantSessionCategory(WS, ROOT_SES, {
        level: decision.level,
        categoryKey: decision.categoryKey,
      }),
    ).toBe(true);

    runPermissionAutoResolveForSession(WS, ROOT_SES, recordingReply(calls));
    await flushMicrotasks();

    expect(calls).toHaveLength(0);
    expect(read(WS, ROOT_SES)).toHaveLength(1);
  });

  test("子会话自己的「在会话期间允许」覆盖该子会话的同类请求", async () => {
    const WS = "ws_subagent_child_grant";
    const ROOT_SES = "ses_subagent_child_grant_root";
    const CHILD_SES = "ses_subagent_child_grant_child";
    const calls: ReplyCall[] = [];
    __setPermissionAutoResolveReplyForTest(recordingReply(calls));
    registerSessionDirectory(WS, ROOT_SES, "/home/me/workspace");
    registerSessionParent(WS, CHILD_SES, ROOT_SES);
    const first = pending("p_child_grant_1", "bash", CHILD_SES, { command: "node scripts/gen.js" });
    const second = pending("p_child_grant_2", "bash", CHILD_SES, { command: "node scripts/gen.js" });
    seed(WS, ROOT_SES, [first, second]);
    cleanups.push(registerSyncEntry(WS));

    const { classifyPermissionRequest } = await import("./permission-decision");
    const decision = classifyPermissionRequest(first, { workspaceRoot: "/home/me/workspace" });
    expect(
      grantSessionCategory(WS, CHILD_SES, {
        level: decision.level,
        categoryKey: decision.categoryKey,
      }),
    ).toBe(true);

    runPermissionAutoResolveForSession(WS, ROOT_SES, recordingReply(calls));
    await flushMicrotasks();

    expect(calls.map((call) => call.requestID)).toEqual([first.id, second.id]);
    expect(read(WS, ROOT_SES)).toEqual([]);
  });
});

describe("deny 优先与可靠性", () => {
  test("会话规则显式 deny 优先于自动放行", async () => {
    const WS = "ws_deny";
    const SES = "ses_deny";
    const calls: ReplyCall[] = [];
    __setPermissionAutoResolveReplyForTest(recordingReply(calls));
    setCachedSessionRuleset(WS, SES, [{ permission: "bash", pattern: "*", action: "deny" }]);
    const ls = pending("p_deny", "bash", SES, { command: "ls" });
    seed(WS, SES, [ls]);
    cleanups.push(registerSyncEntry(WS));

    runPermissionAutoResolveForSession(WS, SES, recordingReply(calls));
    await flushMicrotasks();

    expect(calls).toHaveLength(0);
    expect(read(WS, SES)).toEqual([ls]);
  });

  test("在途去重：重入触发只 reply 一次", async () => {
    const WS = "ws_dedupe";
    const SES = "ses_dedupe";
    const calls: ReplyCall[] = [];
    __setPermissionAutoResolveReplyForTest(recordingReply(calls));
    const ls = pending("p_dedupe", "bash", SES, { command: "ls" });
    seed(WS, SES, [ls]);
    cleanups.push(registerSyncEntry(WS));

    runPermissionAutoResolveForSession(WS, SES, recordingReply(calls));
    expect(isAutoResolvingPermission(ls.id)).toBe(true);
    runPermissionAutoResolveForSession(WS, SES, recordingReply(calls));
    await flushMicrotasks();

    expect(calls).toHaveLength(1);
  });

  test("reply 真失败：记失败标记、卡保留、不再重试", async () => {
    const WS = "ws_fail";
    const SES = "ses_fail";
    const calls: ReplyCall[] = [];
    __setPermissionAutoResolveReplyForTest(recordingReply(calls, { fail: true }));
    const ls = pending("p_fail", "bash", SES, { command: "ls" });
    seed(WS, SES, [ls]);
    cleanups.push(registerSyncEntry(WS));

    runPermissionAutoResolveForSession(WS, SES, recordingReply(calls, { fail: true }));
    await flushMicrotasks();

    expect(calls).toHaveLength(1);
    expect(autoResolveFailedPermissions().has(ls.id)).toBe(true);
    expect(read(WS, SES)).toEqual([ls]);
    runPermissionAutoResolveForSession(WS, SES, recordingReply(calls, { fail: true }));
    await flushMicrotasks();
    expect(calls).toHaveLength(1);
  });

  test("无活跃 sync 连接：不 reply、不记失败", async () => {
    const WS = "ws_noconn";
    const SES = "ses_noconn";
    const calls: ReplyCall[] = [];
    const ls = pending("p_noconn", "bash", SES, { command: "ls" });
    seed(WS, SES, [ls]);

    runPermissionAutoResolveForSession(WS, SES, recordingReply(calls));
    await flushMicrotasks();

    expect(calls).toHaveLength(0);
    expect(autoResolveFailedPermissions().has(ls.id)).toBe(false);
    expect(read(WS, SES)).toEqual([ls]);
  });

  test("缓存写入即触发（不看选中态）", async () => {
    const WS = "ws_watch";
    const SES = "ses_watch";
    const calls: ReplyCall[] = [];
    __setPermissionAutoResolveReplyForTest(recordingReply(calls));
    const ls = pending("p_watch", "bash", SES, { command: "ls" });
    cleanups.push(registerSyncEntry(WS));

    ensurePermissionAutoResolverStarted();
    seed(WS, SES, [ls]);
    await flushMicrotasks();

    expect(calls).toEqual([{ requestID: ls.id, reply: "once" }]);
    expect(read(WS, SES)).toEqual([]);
  });
});
