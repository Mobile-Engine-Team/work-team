/**
 * 钉住发送前「云端模型策略」准备（domains/model-policy）的契约：
 * - 首页「深度洞察」四个预置专家团 slug 命中 deep-insight 能力；
 * - 会话 lead 优先、未命中回退草稿 lead（首发时草稿 lead 在派发后才 transfer）；
 * - 非团队 lead / 未召唤 / 未知 slug 返回 null；
 * - 命中时经桌面桥发送一次 modelPolicy:prepareSession，失败（桥接 reject、ok:false、
 *   无桌面桥）静默不抛；
 * - dispatchPrompt 在 promptAsync 之前完成会话能力登记（choke point 回归）。
 *
 * mock 纪律（docs/development-guidelines.md §8）：window / localStorage / IPC 桥一律用
 * src/test/helpers/mock-window.ts，不直接给 globalThis.window 赋值、不用 mock.module。
 */

import { afterEach, describe, expect, test } from "bun:test";

import { MODEL_POLICY_CAPABILITY_IDS } from "@openwork/types/model-policy-contract";

import type { Client } from "../src/app/types";
import {
  prepareModelPolicySession,
  type ModelPolicyPrepareResult,
} from "../src/react-app/domains/auth/mobilework-client";
import type { ActiveLeadAgent } from "../src/react-app/domains/experts/expert-handoff";
import {
  clearActiveLeadAgent,
  setActiveLeadAgent,
  setDraftActiveLeadAgent,
} from "../src/react-app/domains/experts/expert-handoff";
import {
  __resetModelPolicySessionRegistryForTest,
  hasModelPolicyWorkForSession,
  prepareModelPolicyForSend,
  resolveModelPolicyCapabilityForSession,
} from "../src/react-app/domains/model-policy/model-policy-session";
import { useSessionActivityStore } from "../src/react-app/domains/session/status/session-activity-store";
import {
  dispatchPrompt,
  type PreparedPromptRequest,
} from "../src/react-app/shell/session-route-prompt";
import {
  installBridgeMock,
  installLocalStorageMock,
  type MobileWorkBridgeInvoke,
} from "../src/test/helpers/mock-window";

const DEEP_INSIGHT = MODEL_POLICY_CAPABILITY_IDS.deepInsight;

/** 首页「深度洞察」场景的四个内置专家团 slug（与云端策略契约登记一致）。 */
const DEEP_INSIGHT_TEAM_SLUGS = [
  "deepinsight-mw",
  "deepinsight-zyzx-mw-light",
  "deeptrading-agent-team",
  "shoppers-pro",
];

type MockHandleList = Array<{ restore: () => void }>;

const mockHandles: MockHandleList = [];

function track<T extends { restore: () => void }>(handle: T): T {
  mockHandles.push(handle);
  return handle;
}

/** 安装 localStorage 替身（window 同时就位）；返回 storage 本体。 */
function installStorage(): Storage {
  return track(installLocalStorageMock()).storage;
}

/** 在已安装的 storage 之上再安装桌面桥（window.__MOBILEWORK__）。 */
function installBridge(invoke: MobileWorkBridgeInvoke, storage: Storage): void {
  track(installBridgeMock(invoke, { localStorage: storage }));
}

/** 一次性安装 localStorage + 桌面桥。 */
function installBridgeWithStorage(invoke: MobileWorkBridgeInvoke): Storage {
  const storage = installStorage();
  installBridge(invoke, storage);
  return storage;
}

function teamLead(slug: string): Omit<ActiveLeadAgent, "scope"> {
  return { agentId: `agent-${slug}`, name: slug, kind: "team", slug };
}

function sessionLead(slug: string, workspaceId: string, sessionId: string): ActiveLeadAgent {
  return { ...teamLead(slug), scope: { kind: "session", workspaceId, sessionId } };
}

afterEach(() => {
  __resetModelPolicySessionRegistryForTest();
  while (mockHandles.length > 0) mockHandles.pop()?.restore();
  useSessionActivityStore.setState({
    recordsByWorkspaceId: {},
    statusesByWorkspaceId: {},
  });
});

describe("resolveModelPolicyCapabilityForSession", () => {
  test("四个首页深度洞察专家团 slug 都命中 deep-insight 能力（首发允许回退草稿 lead）", () => {
    installStorage();
    for (const slug of DEEP_INSIGHT_TEAM_SLUGS) {
      setDraftActiveLeadAgent(teamLead(slug));
      expect(
        resolveModelPolicyCapabilityForSession("ws1", "sess1", { allowDraftLead: true }),
      ).toBe(DEEP_INSIGHT);
    }
  });

  test("已有会话的发送不回退草稿 lead（草稿页刚召唤的专家不得套到旧会话上）", () => {
    installStorage();
    setDraftActiveLeadAgent(teamLead("deepinsight-mw"));
    expect(resolveModelPolicyCapabilityForSession("ws1", "existing-session")).toBeNull();
  });

  test("会话 lead 优先于草稿 lead（续发按已登记的会话主专家团识别）", () => {
    installStorage();
    setDraftActiveLeadAgent(teamLead("shoppers-pro"));
    setActiveLeadAgent(sessionLead("deepinsight-mw", "ws1", "sess1"));
    expect(resolveModelPolicyCapabilityForSession("ws1", "sess1")).toBe(DEEP_INSIGHT);
  });

  test("非团队 lead、未召唤、未知团队 slug、无 slug 的团队都返回 null", () => {
    installStorage();
    expect(resolveModelPolicyCapabilityForSession("ws1", "sess1")).toBeNull();

    // 单专家与数智员工即使 slug 撞上预置团队，也不按团队识别
    setDraftActiveLeadAgent({
      ...teamLead(DEEP_INSIGHT_TEAM_SLUGS[0]),
      kind: "expert",
    });
    expect(resolveModelPolicyCapabilityForSession("ws1", "sess1")).toBeNull();
    setDraftActiveLeadAgent({
      ...teamLead(DEEP_INSIGHT_TEAM_SLUGS[0]),
      kind: "staff",
    });
    expect(resolveModelPolicyCapabilityForSession("ws1", "sess1")).toBeNull();

    setDraftActiveLeadAgent(teamLead("unknown-team"));
    expect(resolveModelPolicyCapabilityForSession("ws1", "sess1")).toBeNull();

    const { slug: _omit, ...teamWithoutSlug } = teamLead(DEEP_INSIGHT_TEAM_SLUGS[0]);
    setDraftActiveLeadAgent(teamWithoutSlug);
    expect(resolveModelPolicyCapabilityForSession("ws1", "sess1")).toBeNull();
  });
});

describe("prepareModelPolicyForSend", () => {
  test("命中能力时经桌面桥发送一次 modelPolicy:prepareSession", async () => {
    const calls: Array<{ action: string; payload?: unknown }> = [];
    installBridgeWithStorage((action, payload) => {
      calls.push({ action, payload });
      return Promise.resolve({ ok: true, capabilityId: DEEP_INSIGHT });
    });
    setDraftActiveLeadAgent(teamLead("deepinsight-mw"));

    await expect(
      prepareModelPolicyForSend({ workspaceId: "ws1", sessionId: "sess1", allowDraftLead: true }),
    ).resolves.toBeUndefined();

    expect(calls).toEqual([
      {
        action: "modelPolicy:prepareSession",
        payload: { sessionId: "sess1", capabilityId: DEEP_INSIGHT },
      },
    ]);
  });

  test("未命中能力时不调用桥接", async () => {
    const calls: Array<{ action: string; payload?: unknown }> = [];
    installBridgeWithStorage((action, payload) => {
      calls.push({ action, payload });
      return Promise.resolve({ ok: true });
    });
    setDraftActiveLeadAgent(teamLead("unknown-team"));

    await prepareModelPolicyForSend({ workspaceId: "ws1", sessionId: "sess1" });

    expect(calls).toEqual([]);
  });

  test("桥接返回 ok:false 时静默（不抛、不重试）", async () => {
    const calls: string[] = [];
    installBridgeWithStorage((action) => {
      calls.push(action);
      return Promise.resolve({
        ok: false,
        errorCode: "invalid-payload",
        error: "invalid-payload",
      } satisfies ModelPolicyPrepareResult);
    });
    setDraftActiveLeadAgent(teamLead("deepinsight-mw"));

    await expect(
      prepareModelPolicyForSend({ workspaceId: "ws1", sessionId: "sess1", allowDraftLead: true }),
    ).resolves.toBeUndefined();
    expect(calls).toEqual(["modelPolicy:prepareSession"]);
  });

  test("桥接 reject 时静默", async () => {
    installBridgeWithStorage(() => Promise.reject(new Error("ipc down")));
    setDraftActiveLeadAgent(teamLead("deepinsight-mw"));

    await expect(
      prepareModelPolicyForSend({ workspaceId: "ws1", sessionId: "sess1", allowDraftLead: true }),
    ).resolves.toBeUndefined();
  });

  test("无桌面桥时静默，且 prepareModelPolicySession 返回 desktop-required", async () => {
    installStorage();
    setDraftActiveLeadAgent(teamLead("deepinsight-mw"));

    await expect(
      prepareModelPolicyForSend({ workspaceId: "ws1", sessionId: "sess1", allowDraftLead: true }),
    ).resolves.toBeUndefined();
    expect(
      await prepareModelPolicySession({ sessionId: "sess1", capabilityId: DEEP_INSIGHT }),
    ).toEqual({
      ok: false,
      errorCode: "desktop-required",
      error: "desktop-required",
    });
  });

  test("完全没有 window（服务端/无宿主环境）时静默", async () => {
    // 不用 mock：window 缺席时 bridge() 直接返回 null，专家 lead 读取也会自行兜底。
    await expect(
      prepareModelPolicyForSend({ workspaceId: "ws1", sessionId: "sess1" }),
    ).resolves.toBeUndefined();
  });
});

describe("dispatchPrompt 云端模型策略接入", () => {
  test("在派发 promptAsync 之前完成会话能力登记", async () => {
    const events: string[] = [];
    installBridgeWithStorage((action) => {
      events.push(`bridge:${action}`);
      return Promise.resolve({ ok: true });
    });
    setDraftActiveLeadAgent(teamLead("deepinsight-mw"));

    // dispatchPrompt 只消费 prepared 的三个字段；直接给最小载荷，避免拉起完整
    // preparePromptRequest 管线（本用例只钉派发顺序）。
    const prepared: PreparedPromptRequest = {
      promptRequest: { messageID: "msg-model-policy", parts: [] },
      system: "",
      recoveryRegistration: { accepted: () => {}, failed: () => {} },
    };
    // 测试桩按 dispatchPrompt 实际消费的 session.promptAsync 形状提供，SDK Client
    // 的完整形状无法在不触达真实传输层的前提下构造（与既有 session-route-prompt
    // 测试同一写法）。
    const client = {
      session: {
        promptAsync: async () => {
          events.push("promptAsync");
          return {};
        },
      },
    } as unknown as Client;

    await dispatchPrompt({
      client,
      workspaceId: "ws1",
      sessionId: "sess1",
      prepared,
      model: undefined,
      agent: null,
      variant: null,
      mark: () => {},
      firstSend: true,
    });

    expect(events).toEqual(["bridge:modelPolicy:prepareSession", "promptAsync"]);
  });
});

describe("会话切换/退出专家后撤销登记", () => {
  test("已登记会话不再命中能力时，下一次发送撤销登记且只发一次解绑", async () => {
    const calls: Array<{ action: string; payload?: unknown }> = [];
    installBridgeWithStorage((action, payload) => {
      calls.push({ action, payload });
      if (action === "modelPolicy:forgetSession") {
        return Promise.resolve({ ok: true, cleared: true });
      }
      return Promise.resolve({ ok: true, capabilityId: DEEP_INSIGHT });
    });
    setActiveLeadAgent(sessionLead("deepinsight-mw", "ws1", "sess1"));

    const policyCalls = () =>
      calls.filter((call) => call.action.startsWith("modelPolicy:")).map((call) => call.action);

    await prepareModelPolicyForSend({ workspaceId: "ws1", sessionId: "sess1" });
    expect(policyCalls()).toEqual(["modelPolicy:prepareSession"]);

    // 会话内退出专家：会话 lead 被清掉，本会话不再属于深度洞察能力
    clearActiveLeadAgent("ws1", "sess1");
    await prepareModelPolicyForSend({ workspaceId: "ws1", sessionId: "sess1" });
    expect(policyCalls()).toEqual([
      "modelPolicy:prepareSession",
      "modelPolicy:forgetSession",
    ]);
    expect(calls[1]?.payload).toEqual({ sessionId: "sess1" });

    // 撤销后再发：不再产生任何策略 IPC
    await prepareModelPolicyForSend({ workspaceId: "ws1", sessionId: "sess1" });
    expect(policyCalls()).toEqual([
      "modelPolicy:prepareSession",
      "modelPolicy:forgetSession",
    ]);
  });

  test("hasModelPolicyWorkForSession：命中能力或待撤销为 true，普通会话 false", async () => {
    installBridgeWithStorage(() => Promise.resolve({ ok: true, capabilityId: DEEP_INSIGHT }));
    setActiveLeadAgent(sessionLead("shoppers-pro", "ws1", "sess1"));
    expect(hasModelPolicyWorkForSession("ws1", "sess1")).toBe(true);
    expect(hasModelPolicyWorkForSession("ws1", "other-session")).toBe(false);

    await prepareModelPolicyForSend({ workspaceId: "ws1", sessionId: "sess1" });
    clearActiveLeadAgent("ws1", "sess1");
    // 尚未撤销：同步预判仍要走进异步准备去解绑
    expect(hasModelPolicyWorkForSession("ws1", "sess1")).toBe(true);
    await prepareModelPolicyForSend({ workspaceId: "ws1", sessionId: "sess1" });
    expect(hasModelPolicyWorkForSession("ws1", "sess1")).toBe(false);
  });
});

describe("dispatchPrompt 对草稿 lead 的隔离", () => {
  function minimalPrepared(): PreparedPromptRequest {
    return {
      promptRequest: { messageID: "msg-model-policy", parts: [] },
      system: "",
      recoveryRegistration: { accepted: () => {}, failed: () => {} },
    };
  }

  function minimalClient(events: string[]): Client {
    return {
      session: {
        promptAsync: async () => {
          events.push("promptAsync");
          return {};
        },
      },
    } as unknown as Client;
  }

  test("续发（非首发）不因草稿 lead 而登记", async () => {
    const events: string[] = [];
    installBridgeWithStorage((action) => {
      events.push(`bridge:${action}`);
      return Promise.resolve({ ok: true });
    });
    setDraftActiveLeadAgent(teamLead("deepinsight-mw"));

    await dispatchPrompt({
      client: minimalClient(events),
      workspaceId: "ws1",
      sessionId: "existing-session",
      prepared: minimalPrepared(),
      model: undefined,
      agent: null,
      variant: null,
      mark: () => {},
    });

    expect(events).toEqual(["promptAsync"]);
  });
});
