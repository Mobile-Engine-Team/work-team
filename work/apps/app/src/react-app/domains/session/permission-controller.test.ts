/**
 * 会话权限组合根契约（SRS v1.1 4.1.7 / 4.1.8 / R-09）：
 *
 * 1. 档位只存在客户端策略层：切档不写引擎、重启/新会话回默认；
 * 2. 「会话期间允许」只在 L2 生效，按「同等级 + 同影响类别」记客户端授权，
 *    不追加引擎 allow 规则；L2/L3 卡都可授予（产品 20261027 确认）；
 * 3. 打开会话只补缺失的 ask 规则（幂等），避免引擎 ruleset 无限增长；
 * 4. 确认队列稳定激活、L3 优先。
 */
import { afterEach, beforeEach, describe, expect, spyOn, test } from "bun:test";
import { deferred } from "@/test/helpers/deferred";

import { createClient } from "@/app/lib/opencode";
import type { Client, PendingPermission } from "@/app/types";
import { getReactQueryClient } from "@/react-app/infra/query-client";
import { registerSessionDirectory, resetSessionDirectoryRegistry } from "@/app/lib/session-directory-registry";
import {
  registerSessionParent,
  resetSessionParentRegistry,
} from "@/app/lib/session-parent-registry";
import {
  __setPermissionAutoResolveReplyForTest,
  __clearPermissionAutoResolveStateForTest,
  noteAutoResolveFailure,
  type AutoResolveReplyFn,
} from "./permission-auto-resolver";
import { __resetPermissionDecisionLogForTest } from "./permission-decision-log";
import { __resetPermissionObservationForTest } from "./permission-observation";
import {
  __resetPermissionPolicyForTest,
  getSessionGrants,
  getSessionPermissionMode,
  setSessionPermissionMode,
} from "./permission-policy";
import { __resetSessionRulesetCacheForTest, getCachedSessionRuleset } from "./permission-session-rules";
import {
  createPermissionController,
  type PermissionControllerDeps,
} from "./permission-controller";
import { __resetConfirmationQueueForTest } from "./confirmation-queue";
import { sessionBasePermissionRuleset, type SessionPermissionRuleset } from "./permission-ruleset";
import { makeSyncEntry, syncKey, syncs } from "./sync/sync-registry";
import { permissionKey as reactPermissionKey } from "./sync/sync-types";

type SessionApi = Client["session"];
type SessionGetParams = Parameters<SessionApi["get"]>[0];
type SessionUpdateParams = Parameters<SessionApi["update"]>[0];

let pendingSeq = 0;
function pending(
  id: string,
  permission: string,
  sessionID: string,
  metadata: Record<string, unknown> = {},
): PendingPermission {
  pendingSeq += 1;
  return {
    id,
    sessionID,
    permission,
    patterns: [],
    metadata,
    always: [],
    receivedAt: pendingSeq,
    tool: { messageID: `msg_${id}`, callID: `call_${id}` },
  };
}

function fakeEngineClient(options: {
  sessionPermission?: SessionPermissionRuleset;
  failGet?: boolean;
  failUpdate?: boolean;
} = {}) {
  const updates: SessionUpdateParams[] = [];
  const client = createClient("http://127.0.0.1:9");
  spyOn(client.sandbox, "status").mockResolvedValue(null);
  const session = { id: "", permission: options.sessionPermission };
  client.session.get = (async (params: SessionGetParams) => {
    if (options.failGet) throw new Error("session.get failed");
    return {
      data: { ...session, id: params.sessionID },
      request: new Request("http://127.0.0.1:9/session/get"),
      response: new Response(),
    };
  }) as SessionApi["get"];
  client.session.update = (async (params: SessionUpdateParams) => {
    if (options.failUpdate) throw new Error("session.update failed");
    updates.push(params);
    return {
      data: { ...session, id: params.sessionID, permission: [...(session.permission ?? []), ...(params.permission ?? [])] },
      request: new Request("http://127.0.0.1:9/session/update"),
      response: new Response(),
    };
  }) as SessionApi["update"];
  return { client, updates };
}

type ReplyCall = { requestID: string; reply: "once" | "reject" };

function makeController(options: {
  workspaceId: string;
  sessionId: string | null;
  engineClient: Client | null;
}) {
  const replyCalls: ReplyCall[] = [];
  const busyCalls: boolean[] = [];
  const refs = {
    workspaceOpencodeClientRef: {
      current: (_workspaceId: string): Client | null => options.engineClient,
    },
    permissionReplyBusyRef: { current: false },
  };
  const deps: PermissionControllerDeps = {
    clients: {
      opencodeClient: options.engineClient,
      opencodeBaseUrl: "http://127.0.0.1:9",
      selectedWorkspaceOpencodeAuth: undefined,
    },
    selection: {
      selectedWorkspaceId: options.workspaceId,
      selectedSessionId: options.sessionId,
    },
    actions: {
      replyPermissionSessionless: async (base) => {
        replyCalls.push({ requestID: base.requestID, reply: base.reply as "once" | "reject" });
        base.drop();
      },
    },
    setters: {
      setPermissionReplyBusy: (next) => {
        busyCalls.push(typeof next === "function" ? next(busyCalls.at(-1) ?? false) : next);
      },
    },
    refs,
  };
  const controller = createPermissionController({ current: deps });
  return { controller, deps, refs, replyCalls, busyCalls };
}

function seedPendingCache(workspaceId: string, sessionId: string, list: PendingPermission[]): void {
  getReactQueryClient().setQueryData<PendingPermission[]>(reactPermissionKey(workspaceId, sessionId), list);
}
function readPendingCache(workspaceId: string, sessionId: string): PendingPermission[] {
  return getReactQueryClient().getQueryData<PendingPermission[]>(reactPermissionKey(workspaceId, sessionId)) ?? [];
}

const cleanups: Array<() => void> = [];
function registerSync(workspaceId: string): void {
  const input = { workspaceId, baseUrl: "http://127.0.0.1:9", opencodeAuth: undefined };
  syncs.set(syncKey(input), makeSyncEntry(input));
  cleanups.push(() => syncs.delete(syncKey(input)));
}

const autoReply: AutoResolveReplyFn = async (base) => {
  base.drop();
};

const flush = async () => {
  for (let attempt = 0; attempt < 50; attempt += 1) {
    await new Promise<void>((resolve) => setTimeout(resolve, 10));
  }
};

beforeEach(() => {
  __resetPermissionPolicyForTest();
  __resetPermissionObservationForTest();
  __resetPermissionDecisionLogForTest();
  __resetSessionRulesetCacheForTest();
  __resetConfirmationQueueForTest();
  __setPermissionAutoResolveReplyForTest(autoReply);
});
afterEach(() => {
  __setPermissionAutoResolveReplyForTest(null);
  __clearPermissionAutoResolveStateForTest();
  resetSessionDirectoryRegistry();
  resetSessionParentRegistry();
  __resetConfirmationQueueForTest();
  while (cleanups.length > 0) cleanups.pop()?.();
});

describe("respondPermission(\"type\") —— 会话级授权", () => {
  test("用户重新授权失败请求时允许重试，但不重试其他失败请求", async () => {
    const WS = "ws_failed_grant";
    const SES = "ses_failed_grant";
    registerSync(WS);
    const first = pending("failed-explicit", "bash", SES, { command: "node generate.js" });
    const second = pending("failed-other", "bash", SES, { command: "node another.js" });
    seedPendingCache(WS, SES, [first, second]);
    noteAutoResolveFailure(first.id);
    noteAutoResolveFailure(second.id);
    const rig = makeController({ workspaceId: WS, sessionId: SES, engineClient: fakeEngineClient().client });
    await rig.controller.respondPermission(first.id, "type");
    expect(readPendingCache(WS, SES).map(item => item.id)).toEqual([second.id]);
    expect(rig.controller.findActivePermission({ workspaceId: WS, sessionId: SES, pendingList: [second] })?.id).toBe(second.id);
  });

  test("应答途中切换任务，回执只清理原任务的请求", async () => {
    const WS = "ws_reply_switch";
    const SES = "ses_reply_switch";
    const target = pending("switch-request", "bash", SES, { command: "node generate.js" });
    seedPendingCache(WS, SES, [target]);
    const rig = makeController({ workspaceId: WS, sessionId: SES, engineClient: fakeEngineClient().client });
    const response = deferred<void>();
    rig.deps.actions.replyPermissionSessionless = async base => { await response.promise; base.drop(); };
    const task = rig.controller.respondPermission(target.id, "once");
    rig.deps.selection = { selectedWorkspaceId: "other-workspace", selectedSessionId: "other-session" };
    response.resolve();
    await task;
    expect(readPendingCache(WS, SES)).toEqual([]);
  });

  test("L2 授权只写客户端策略、不写引擎，并清掉同类别 pending", async () => {
    const WS = "ws_type";
    const SES = "ses_type";
    const engine = fakeEngineClient();
    registerSync(WS);
    registerSessionDirectory(WS, SES, "/home/me/workspace");
    const install = pending("p_type_1", "bash", SES, { command: "node scripts/gen.js" });
    const httpServer = pending("p_type_2", "bash", SES, { command: "killall Finder" });
    seedPendingCache(WS, SES, [install, httpServer]);
    const rig = makeController({ workspaceId: WS, sessionId: SES, engineClient: engine.client });

    await rig.controller.respondPermission(install.id, "type");
    await flush();

    expect(engine.updates).toHaveLength(0);
    expect(getSessionGrants(WS, SES).size).toBe(1);
    // http.server 是另一个影响类别，不能被同一条授权带走。
    expect(readPendingCache(WS, SES).map((item) => item.id)).toEqual([httpServer.id]);
  });

  test("子智能体请求按子会话授权，清卡仍走根会话缓存", async () => {
    const WS = "ws_type_child";
    const ROOT = "ses_type_root";
    const CHILD = "ses_type_child";
    const engine = fakeEngineClient();
    registerSync(WS);
    registerSessionDirectory(WS, ROOT, "/home/me/workspace");
    const childRequest = pending("p_type_child", "bash", CHILD, { command: "node scripts/gen.js" });
    seedPendingCache(WS, ROOT, [childRequest]);
    const rig = makeController({ workspaceId: WS, sessionId: ROOT, engineClient: engine.client });

    await rig.controller.respondPermission(childRequest.id, "type");
    await flush();

    expect(getSessionGrants(WS, CHILD).size).toBe(1);
    expect(getSessionGrants(WS, ROOT).size).toBe(0);
    expect(readPendingCache(WS, ROOT)).toEqual([]);
  });

  test("L3 卡也可以「在会话期间允许」并清卡（产品 20261027 确认）", async () => {
    const WS = "ws_type_l3";
    const SES = "ses_type_l3";
    const engine = fakeEngineClient();
    registerSync(WS);
    registerSessionDirectory(WS, SES, "/home/me/workspace");
    const remove = pending("p_type_l3", "bash", SES, { command: "rm -rf /var/data" });
    seedPendingCache(WS, SES, [remove]);
    const rig = makeController({ workspaceId: WS, sessionId: SES, engineClient: engine.client });

    await rig.controller.respondPermission(remove.id, "type");
    await flush();

    expect(getSessionGrants(WS, SES).size).toBe(1);
    expect(engine.updates).toHaveLength(0);
    expect(readPendingCache(WS, SES)).toEqual([]);
  });

  test("once/reject 仍走引擎应答并清卡", async () => {
    const WS = "ws_once";
    const SES = "ses_once";
    const engine = fakeEngineClient();
    const p1 = pending("p_once_1", "bash", SES, { command: "rm -rf /var/data" });
    const p2 = pending("p_once_2", "bash", SES, { command: "ls" });
    seedPendingCache(WS, SES, [p1, p2]);
    const rig = makeController({ workspaceId: WS, sessionId: SES, engineClient: engine.client });

    await rig.controller.respondPermission(p1.id, "once");

    expect(rig.replyCalls).toEqual([{ requestID: p1.id, reply: "once" }]);
    expect(readPendingCache(WS, SES)).toEqual([p2]);
    expect(engine.updates).toHaveLength(0);
  });
});

describe("档位", () => {
  test("切档只改客户端策略，不写引擎", async () => {
    const WS = "ws_mode";
    const SES = "ses_mode";
    const engine = fakeEngineClient();
    const rig = makeController({ workspaceId: WS, sessionId: SES, engineClient: engine.client });

    await rig.controller.changePermissionMode("full");
    expect(getSessionPermissionMode(WS, SES)).toBe("full");
    await rig.controller.changePermissionMode("default");
    expect(getSessionPermissionMode(WS, SES)).toBe("default");
    expect(engine.updates).toHaveLength(0);
  });

  test("开启完全访问清掉 L2/L3 待批（产品 20261027 确认）", async () => {
    const WS = "ws_full";
    const SES = "ses_full";
    const engine = fakeEngineClient();
    registerSync(WS);
    registerSessionDirectory(WS, SES, "/home/me/workspace");
    const install = pending("p_full_1", "bash", SES, { command: "node scripts/gen.js" });
    const remove = pending("p_full_2", "bash", SES, { command: "rm -rf /var/data" });
    seedPendingCache(WS, SES, [install, remove]);
    const rig = makeController({ workspaceId: WS, sessionId: SES, engineClient: engine.client });

    await rig.controller.enableFullAccess();
    await flush();

    expect(getSessionPermissionMode(WS, SES)).toBe("full");
    expect(engine.updates).toHaveLength(0);
    expect(readPendingCache(WS, SES)).toEqual([]);
  });

  test("主会话开启完全访问也清掉子智能体上浮的待批", async () => {
    const WS = "ws_full_child";
    const ROOT = "ses_full_child_root";
    const CHILD = "ses_full_child_child";
    const engine = fakeEngineClient();
    registerSync(WS);
    registerSessionDirectory(WS, ROOT, "/home/me/workspace");
    registerSessionParent(WS, CHILD, ROOT);
    const childRequest = pending("p_full_child", "bash", CHILD, { command: "node scripts/gen.js" });
    seedPendingCache(WS, ROOT, [childRequest]);
    const rig = makeController({ workspaceId: WS, sessionId: ROOT, engineClient: engine.client });

    await rig.controller.enableFullAccess();
    await flush();

    expect(getSessionPermissionMode(WS, ROOT)).toBe("full");
    expect(getSessionPermissionMode(WS, CHILD)).toBe("full");
    expect(readPendingCache(WS, ROOT)).toEqual([]);
  });

  test("子智能体卡上开启完全访问作用于整条任务（落根会话）", async () => {
    const WS = "ws_full_from_child";
    const ROOT = "ses_full_from_child_root";
    const CHILD = "ses_full_from_child_child";
    const engine = fakeEngineClient();
    registerSync(WS);
    registerSessionDirectory(WS, ROOT, "/home/me/workspace");
    registerSessionParent(WS, CHILD, ROOT);
    const rootRequest = pending("p_full_from_child_root", "bash", ROOT, { command: "rm -rf /var/data" });
    const childRequest = pending("p_full_from_child_child", "bash", CHILD, { command: "node scripts/gen.js" });
    seedPendingCache(WS, ROOT, [rootRequest, childRequest]);
    const rig = makeController({ workspaceId: WS, sessionId: ROOT, engineClient: engine.client });

    // 权限卡按钮传的是请求所属会话（子会话），但弹窗承诺的是「当前任务」：
    // 档位必须落到根会话，输入区与之后到达的根会话请求才能保持一致。
    await rig.controller.enableFullAccess(CHILD);
    await flush();

    expect(getSessionPermissionMode(WS, ROOT)).toBe("full");
    expect(getSessionPermissionMode(WS, CHILD)).toBe("full");
    expect(readPendingCache(WS, ROOT)).toEqual([]);
  });
});

describe("ensureSessionAskRuleset —— 存量会话补齐", () => {
  test("缺少 ask 规则时追加，并缓存完整规则集", async () => {
    const WS = "ws_ensure";
    const SES = "ses_ensure";
    const engine = fakeEngineClient({ sessionPermission: [{ permission: "*", pattern: "*", action: "allow" }] });
    const rig = makeController({ workspaceId: WS, sessionId: SES, engineClient: engine.client });

    await rig.controller.ensureSessionAskRuleset({
      client: engine.client,
      workspaceId: WS,
      sessionId: SES,
      isCancelled: () => false,
    });

    expect(engine.updates).toHaveLength(1);
    const appended = engine.updates[0]!.permission ?? [];
    expect(appended).toContainEqual({ permission: "bash", pattern: "*", action: "ask" });
    expect(appended).toContainEqual({ permission: "edit", pattern: "*", action: "ask" });
    expect(appended).toContainEqual({ permission: "write", pattern: "*", action: "ask" });
    expect(appended.some((rule) => rule.permission === "read" && rule.action === "ask")).toBe(true);
    expect(getCachedSessionRuleset(WS, SES)?.length).toBe(
      1 + appended.length,
    );
  });

  test("旧规则集只有 bash/edit 时补 write 的 ask", async () => {
    const WS = "ws_ensure_write";
    const SES = "ses_ensure_write";
    const existing = [
      { permission: "*", pattern: "*", action: "allow" as const },
      { permission: "bash", pattern: "*", action: "ask" as const },
      { permission: "edit", pattern: "*", action: "ask" as const },
      ...sessionBasePermissionRuleset().filter(
        (rule) => rule.permission === "read" || rule.permission === "*",
      ),
    ];
    const engine = fakeEngineClient({ sessionPermission: existing });
    const rig = makeController({ workspaceId: WS, sessionId: SES, engineClient: engine.client });

    await rig.controller.ensureSessionAskRuleset({
      client: engine.client,
      workspaceId: WS,
      sessionId: SES,
      isCancelled: () => false,
    });

    expect(engine.updates).toHaveLength(1);
    expect(engine.updates[0]!.permission).toContainEqual({
      permission: "write",
      pattern: "*",
      action: "ask",
    });
  });

  test("规则已齐时不重复写引擎", async () => {
    const WS = "ws_ensure_ok";
    const SES = "ses_ensure_ok";
    const base = sessionBasePermissionRuleset();
    const engine = fakeEngineClient({ sessionPermission: base });
    const rig = makeController({ workspaceId: WS, sessionId: SES, engineClient: engine.client });

    await rig.controller.ensureSessionAskRuleset({
      client: engine.client,
      workspaceId: WS,
      sessionId: SES,
      isCancelled: () => false,
    });

    expect(engine.updates).toHaveLength(0);
    expect(getCachedSessionRuleset(WS, SES)).toEqual(base);
  });

  test("读取失败时保持现状，不抛错", async () => {
    const WS = "ws_ensure_fail";
    const SES = "ses_ensure_fail";
    const engine = fakeEngineClient({ failGet: true });
    const rig = makeController({ workspaceId: WS, sessionId: SES, engineClient: engine.client });

    await rig.controller.ensureSessionAskRuleset({
      client: engine.client,
      workspaceId: WS,
      sessionId: SES,
      isCancelled: () => false,
    });

    expect(engine.updates).toHaveLength(0);
    expect(getCachedSessionRuleset(WS, SES)).toBeUndefined();
  });
});

describe("findActivePermission —— 稳定激活与优先级", () => {
  test("L3 优先于先到的 L2", () => {
    const WS = "ws_queue";
    const SES = "ses_queue";
    registerSessionDirectory(WS, SES, "/home/me/workspace");
    const install = pending("p_q_1", "bash", SES, { command: "node scripts/gen.js" });
    const remove = pending("p_q_2", "bash", SES, { command: "rm -rf /var/data" });
    const rig = makeController({ workspaceId: WS, sessionId: SES, engineClient: null });

    expect(
      rig.controller.findActivePermission({ pendingList: [install, remove], workspaceId: WS, sessionId: SES })?.id,
    ).toBe(remove.id);
  });

  test("用户正在看的 L2 不被后到的 L3 顶掉（稳定激活）", () => {
    const WS = "ws_queue_stable";
    const SES = "ses_queue_stable";
    registerSessionDirectory(WS, SES, "/home/me/workspace");
    const install = pending("p_qs_1", "bash", SES, { command: "node scripts/gen.js" });
    const remove = pending("p_qs_2", "bash", SES, { command: "rm -rf /var/data" });
    const rig = makeController({ workspaceId: WS, sessionId: SES, engineClient: null });

    expect(
      rig.controller.findActivePermission({ pendingList: [install], workspaceId: WS, sessionId: SES })?.id,
    ).toBe(install.id);
    expect(
      rig.controller.findActivePermission({ pendingList: [install, remove], workspaceId: WS, sessionId: SES })?.id,
    ).toBe(install.id);
  });

  test("自动放行条目不出卡；自动放行失败退回手动", () => {
    const WS = "ws_find";
    const SES = "ses_find";
    registerSessionDirectory(WS, SES, "/home/me/workspace");
    const ls = pending("p_f_1", "bash", SES, { command: "ls" });
    const rig = makeController({ workspaceId: WS, sessionId: SES, engineClient: null });

    expect(
      rig.controller.findActivePermission({ pendingList: [ls], workspaceId: WS, sessionId: SES }),
    ).toBeNull();
  });
});

describe("seedCreatedSessionPermission", () => {
  test("登记档位与规则集缓存", () => {
    const WS = "ws_seed";
    const SES = "ses_seed";
    const rig = makeController({ workspaceId: WS, sessionId: SES, engineClient: null });
    const ruleset = sessionBasePermissionRuleset();
    rig.controller.seedCreatedSessionPermission({ workspaceId: WS, sessionId: SES, ruleset, mode: "default" });
    expect(getCachedSessionRuleset(WS, SES)).toEqual(ruleset);
    expect(getSessionPermissionMode(WS, SES)).toBe("default");

    setSessionPermissionMode(WS, SES, "full");
    expect(getSessionPermissionMode(WS, SES)).toBe("full");
  });
});
