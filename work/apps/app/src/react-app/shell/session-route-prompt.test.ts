// 钉住发送提交主干（preparePromptRequest / dispatchPrompt）的编排语义：
// 并行启动顺序、专家管理增量的注入位置、system 的空值口径、recovery 登记的
// 时点与失败收口、promptAsync 参数组装。这些正是 sendDraft(原 onSendDraft) /
// submitFirstSend 收敛进本模块时需要保持不变的契约。

import { afterEach, describe, expect, test } from "bun:test";

import type { Client, ComposerDraft } from "@/app/types";
import { dispatchPrompt, preparePromptRequest } from "./session-route-prompt";
import { createPromptMessageId } from "@/react-app/domains/session/sync/prompt-request-id";
import { useSessionActivityStore } from "@/react-app/domains/session/status/session-activity-store";
import { getSessionRecovery } from "@/react-app/domains/session/status/session-recovery-store";
import {
  reloadWorkspaceEngineById,
  setEngineReloadClientResolverForTests,
} from "@/react-app/kernel/engine-reload";

afterEach(() => {
  setEngineReloadClientResolverForTests(null);
  useSessionActivityStore.setState({
    recordsByWorkspaceId: {},
    statusesByWorkspaceId: {},
  });
});

function makeDraft(overrides: Partial<ComposerDraft> = {}): ComposerDraft {
  return {
    mode: "prompt",
    parts: [{ type: "text", text: "你好" }],
    attachments: [],
    text: "你好",
    ...overrides,
  };
}

type PromptAsyncArgs = Record<string, unknown>;

function stubClient(impl: (args: PromptAsyncArgs) => Promise<{ error?: unknown }>) {
  const calls: PromptAsyncArgs[] = [];
  const client = {
    session: {
      promptAsync: async (args: PromptAsyncArgs) => {
        calls.push(args);
        return impl(args);
      },
    },
  } as unknown as Client;
  return { client, calls };
}

function basePrepareParams(events: string[]) {
  return {
    workspaceId: "ws1",
    sessionId: "sess1",
    draft: makeDraft(),
    workspaceRoot: "",
    systemPrompt: {
      client: null,
      hostInfo: null,
      agentForSend: null,
      prefs: { agentTone: "concise", customInstruction: "", tradingConcurrencyCap: 1 },
    },
  } satisfies Parameters<typeof preparePromptRequest>[0];
}

describe("preparePromptRequest", () => {
  test("并行启动 parts/extraParallel,返回稳定 id 与 recovery 登记", async () => {
    const events: string[] = [];
    const messageId = createPromptMessageId();
    const params = {
      ...basePrepareParams(events),
      sessionId: "sess-parallel",
      messageId,
      extraParallel: async () => {
        events.push("extra");
      },
      perf: {
        onPartsDone: (uploadedFileCount: number) => events.push(`parts:${uploadedFileCount}`),
        onSystemReady: () => events.push("system"),
      },
    };
    const prepared = await preparePromptRequest(params);
    expect(prepared.promptRequest.messageID).toBe(messageId);
    expect(prepared.promptRequest.parts.every((part) => typeof part.id === "string" && part.id.startsWith("prt_"))).toBe(true);
    // recovery 登记在 prepare 最后一步完成
    expect(getSessionRecovery("ws1", "sess-parallel")?.messageId).toBe(messageId);
    // extra 被调用;perf 回调按 parts → system 顺序触发
    expect(events).toEqual(["extra", "parts:0", "system"]);
    prepared.recoveryRegistration.failed();
  });

  test("KV 缓存契约:带不带落盘附件,system 逐字节相等(附件指示在 user parts)", async () => {
    const plain = await preparePromptRequest({ ...basePrepareParams([]), sessionId: "sess-stable-plain" });
    const file = new File([new Uint8Array([1, 2, 3])], "a.txt", { type: "text/plain" });
    const withAttachment = await preparePromptRequest({
      ...basePrepareParams([]),
      sessionId: "sess-stable-att",
      draft: makeDraft({
        attachments: [{ id: "a.txt", name: "a.txt", mimeType: "text/plain", size: file.size, kind: "file", file }],
      }),
      attachment: { caps: { image: false, video: false }, uploadFile: async () => ".mobilework/inbox/a.txt" },
    });
    expect(withAttachment.system).toBe(plain.system);
    expect(withAttachment.system.length).toBeGreaterThan(0);
    // 附件读取指示随附件标记前置到 user parts 最前,不进 system
    const leading = withAttachment.promptRequest.parts[0] as { type: string; text: string };
    expect(leading.type).toBe("text");
    expect(leading.text.startsWith("[附件文件:.mobilework/inbox/a.txt]\n<mobilework-attachment-policy>\n")).toBe(true);
    plain.recoveryRegistration.failed();
    withAttachment.recoveryRegistration.failed();
  });

  test("system 注入工作区根目录语义:与界面上的工作空间目录一致", async () => {
    const prepared = await preparePromptRequest({
      ...basePrepareParams([]),
      sessionId: "sess-workspace",
      workspaceRoot: "D:/test",
    });
    expect(prepared.system).toContain("工作区根目录（界面上说的「工作空间目录」）：D:/test");
    prepared.recoveryRegistration.failed();
  });
});

describe("dispatchPrompt", () => {
  async function preparedFor(sessionId: string) {
    return preparePromptRequest({ ...basePrepareParams([]), sessionId, messageId: createPromptMessageId() });
  }

  test("成功:参数组装齐全,recovery 保留,run 状态提交并置 running", async () => {
    const events: string[] = [];
    const { client, calls } = stubClient(async () => ({}));
    const prepared = await preparedFor("sess-ok");
    const model = { providerID: "p1", modelID: "m1" };
    // 直接钉 store 方法的调用参数(归一化映射是 store 自己的事,不在此处断言)。
    const activity = useSessionActivityStore.getState();
    const originalMarkRunSubmitted = activity.markRunSubmitted;
    const originalSetRunStatus = activity.setRunStatus;
    const submitted: string[] = [];
    const statuses: unknown[] = [];
    useSessionActivityStore.setState({
      markRunSubmitted: (workspaceId, sessionId, generation) => {
        submitted.push(generation);
        originalMarkRunSubmitted(workspaceId, sessionId, generation);
      },
      setRunStatus: (workspaceId, sessionId, status) => {
        statuses.push(status);
        originalSetRunStatus(workspaceId, sessionId, status);
      },
    });
    try {
      await dispatchPrompt({
        client,
        workspaceId: "ws1",
        sessionId: "sess-ok",
        prepared: { ...prepared, system: "sys" },
        model,
        agent: "build",
        variant: "high",
        mark: (label) => events.push(`mark:${label}`),
      });
    } finally {
      useSessionActivityStore.setState({
        markRunSubmitted: originalMarkRunSubmitted,
        setRunStatus: originalSetRunStatus,
      });
    }
    expect(calls).toHaveLength(1);
    expect(calls[0]).toMatchObject({
      sessionID: "sess-ok",
      messageID: prepared.promptRequest.messageID,
      model,
      agent: "build",
      variant: "high",
      system: "sys",
    });
    expect(events).toEqual(["mark:promptAsync 派发完成"]);
    expect(submitted).toEqual([prepared.promptRequest.messageID]);
    expect(statuses).toEqual(["running"]);
    // accepted():登记保留,供断线恢复追踪本轮
    expect(getSessionRecovery("ws1", "sess-ok")?.messageId).toBe(prepared.promptRequest.messageID);
    prepared.recoveryRegistration.failed();
  });

  test("promptAsync 等待期间已登记 busy，阻止模型变更 reload 打断刚开始的请求", async () => {
    let acceptPrompt: (() => void) | null = null;
    // 赋值发生在 stubClient 的回调里，外层控制流分析会把 acceptPrompt 收窄成 null，
    // 于是 acceptPrompt?.() 会被误判成「Type 'never' 不可调用」。在闭包里读它用的是
    // 声明类型，绕开这个误报（断言本身不变）。
    const runAcceptPrompt = () => acceptPrompt?.();
    const { client } = stubClient(() => new Promise((resolve) => {
      acceptPrompt = () => resolve({});
    }));
    const prepared = await preparedFor("sess-dispatch-busy");

    const pending = dispatchPrompt({
      client,
      workspaceId: "ws1",
      sessionId: "sess-dispatch-busy",
      prepared,
      model: undefined,
      agent: null,
      variant: null,
      mark: () => {},
    });
    await Promise.resolve();

    expect(useSessionActivityStore.getState().getStatus("ws1", "sess-dispatch-busy")).toBe("thinking");
    expect(acceptPrompt).not.toBeNull();
    runAcceptPrompt();
    await pending;
  });

  test("已有 reload 时先等待其完成，再登记 busy 并派发 promptAsync", async () => {
    let finishReload: (() => void) | null = null;
    // 同上：闭包读，避免 acceptPrompt/finishReload 被收窄成 null。
    const runFinishReload = () => finishReload?.();
    setEngineReloadClientResolverForTests(async () => ({
      reloadEngine: () => new Promise((resolve) => {
        // reloadEngine 的契约是 { ok, reloaded?, deferred?, ... }；ok 必填但本函数不读它，
        // 只按 reloaded/deferred 分流。
        finishReload = () => resolve({ ok: true, reloaded: true, deferred: false });
      }),
    }));
    const reload = reloadWorkspaceEngineById("ws1");
    await Promise.resolve();

    const { client, calls } = stubClient(async () => ({}));
    const prepared = await preparedFor("sess-waits-reload");
    const pending = dispatchPrompt({
      client,
      workspaceId: "ws1",
      sessionId: "sess-waits-reload",
      prepared,
      model: undefined,
      agent: null,
      variant: null,
      mark: () => {},
    });
    await Promise.resolve();

    expect(calls).toHaveLength(0);
    expect(useSessionActivityStore.getState().getStatus("ws1", "sess-waits-reload")).toBe("idle");
    expect(finishReload).not.toBeNull();
    runFinishReload();
    await reload;
    await pending;
    expect(calls).toHaveLength(1);
  });

  test("成功:可选项缺省时不下发对应参数(model/agent 键按原样置 undefined)", async () => {
    const { client, calls } = stubClient(async () => ({}));
    const prepared = await preparedFor("sess-minimal");
    await dispatchPrompt({
      client,
      workspaceId: "ws1",
      sessionId: "sess-minimal",
      prepared: { ...prepared, system: "" },
      model: undefined,
      agent: null,
      variant: null,
      mark: () => {},
    });
    expect(calls).toHaveLength(1);
    // 原版就是 `model: x ?? undefined` / `agent: x ?? undefined` 恒置键,此处钉住同一形状
    expect(calls[0].model).toBeUndefined();
    expect(calls[0].agent).toBeUndefined();
    expect(calls[0]).not.toHaveProperty("variant");
    expect(calls[0]).not.toHaveProperty("system");
    expect(calls[0]).not.toHaveProperty("tools");
    prepared.recoveryRegistration.failed();
  });

  test("result.error:recovery 先清、onFailed 次之,抛出序列化后的错误", async () => {
    const events: string[] = [];
    const { client } = stubClient(async () => ({ error: { message: "引擎错误" } }));
    const prepared = await preparedFor("sess-sdk-error");
    const failure = await dispatchPrompt({
      client,
      workspaceId: "ws1",
      sessionId: "sess-sdk-error",
      prepared,
      model: undefined,
      agent: null,
      variant: null,
      mark: () => {},
      onFailed: () => {
        // 调用时点:recovery failed() 已清掉登记
        events.push(getSessionRecovery("ws1", "sess-sdk-error") === null ? "onFailed(after-failed)" : "onFailed(before-failed)");
      },
    }).catch((error: unknown) => error);
    expect(events).toEqual(["onFailed(after-failed)"]);
    expect(failure).toBeInstanceOf(Error);
    expect((failure as Error).message).toBe(JSON.stringify({ message: "引擎错误" }));
    expect(getSessionRecovery("ws1", "sess-sdk-error")).toBeNull();
  });

  test("promptAsync reject:无引擎 session.error 时原样抛出", async () => {
    const raw = new Error("network down");
    const { client } = stubClient(async () => {
      throw raw;
    });
    const prepared = await preparedFor("sess-reject");
    const failure = await dispatchPrompt({
      client,
      workspaceId: "ws1",
      sessionId: "sess-reject",
      prepared,
      model: undefined,
      agent: null,
      variant: null,
      mark: () => {},
    }).catch((error: unknown) => error);
    expect(failure).toBe(raw);
    expect(getSessionRecovery("ws1", "sess-reject")).toBeNull();
    expect(useSessionActivityStore.getState().getStatus("ws1", "sess-reject")).toBe("idle");
  });
});
