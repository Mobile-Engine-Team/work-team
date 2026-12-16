import { expect, test, describe } from "bun:test";
import type { UIMessage } from "ai";
import {
  DecisionType,
  ExtensionsKey,
  ModerateClient,
  mockTransport,
  defaultMafModelPolicy,
  parseMafModelPolicy,
  type ModerateV2Request,
} from "@openwork/maf-shield";
import { MafOutputController } from "./session-output-gate";
import { DEFAULT_MAF_SCREENING, readMafFacets } from "@openwork/maf-shield/host-contract";
import type { MafConfig } from "./maf-runtime";
import type { OpenworkSessionSnapshot } from "@/app/lib/openwork-server";
import { gateActiveRunSnapshot } from "../sync/snapshot-output-gate";
import { beginSessionRun, idleSessionRun } from "../status/session-run-machine";

/** mock 网关 + 全开的配置：让控制器真的走门控路径。 */
function config(overrides: Partial<MafConfig> = {}): MafConfig {
  return {
    enabled: true,
    mock: true,
    configured: false,
    scene: "",
    timeoutMs: 30_000,
    failMode: "close",
    blockActions: { input: "block", output: "block", reasoning: "block" },
    facets: readMafFacets(() => undefined),
    ...overrides,
  };
}

interface Written {
  text: string;
}

/** 注入一个「怎么都连不上」的 MAF，用于走 MAF 不可用（degraded 重试耗尽）分支。 */
function unreachableClient() {
  return new ModerateClient({ transport: mockTransport({ fail: true }), failMode: "close" });
}

function controllerWith(options: { bypassed?: boolean; client?: ModerateClient; config?: MafConfig } = {}) {
  const written: Written[] = [];
  const aborted: string[] = [];
  const degradedSessions: string[] = [];
  const persisted: Array<{ revealedLength: number }> = [];
  const notices: string[] = [];
  const bypassedSessions = new Set<string>();
  const controller = new MafOutputController(
    options.config ?? config(),
    {
      writePartText: (_s, _m, _p, _r, text) => {
        written.push({ text });
      },
      abort: (sessionId) => {
        aborted.push(sessionId);
      },
      // provider 未知时使用下方显式开启的官方总开关。
      resolveProviderId: () => null,
      isBypassed: (sessionId) => options.bypassed === true || bypassedSessions.has(sessionId),
      persistBlocked: (_s, entry) => {
        persisted.push({ revealedLength: entry.revealedLength });
      },
      showNotice: (_s, messageId) => {
        notices.push(messageId);
      },
      // 真实宿主据此 setPhase("timeout") 进入连接暂停流程（见 event-router.ts）。
      onDegraded: (sessionId) => {
        degradedSessions.push(sessionId);
      },
    },
    undefined,
    options.client,
    // degraded 重试退避压到 0：OutputGate 默认退避 [2000, 4000]，settle 只等 10ms，
    // 不压掉的话「MAF 连不上」的断言会在重试跑完之前就执行。
    [0, 0],
  );
  controller.setPolicy(parseMafModelPolicy({ officialMaf: true }));
  return { controller, written, aborted, degradedSessions, persisted, notices };
}

/** 等门控内部那条异步审核队列跑完（feed 是 fire-and-forget）。 */
const settle = () => new Promise((r) => setTimeout(r, 10));

test.each([false, true])("流式开关独立于最终输出开关（流式启用：%s）", async (streamEnabled) => {
  const facets = readMafFacets(() => undefined, {
    ...DEFAULT_MAF_SCREENING, streamOutput: streamEnabled, output: !streamEnabled,
  });
  let calls = 0;
  const base = mockTransport();
  const { controller, written } = controllerWith({
    config: config({ facets }),
    client: new ModerateClient({ transport: { async moderate(request) {
      calls++;
      return base.moderate(request);
    } } }),
  });
  expect(controller.active()).toBe(streamEnabled);
  for (const reasoning of [false, true]) {
    const part = String(reasoning);
    expect(controller.handleCumulative("s", "m", part, reasoning, "", false)).toBe("");
    expect(controller.handleDelta("s", part, "正文")).toBe(streamEnabled);
    expect(controller.handleCumulative("s", "m", part, reasoning, "正文", true))
      .toBe(streamEnabled ? "" : "正文");
  }
  await controller.finalizeSession("s");
  expect(calls > 0).toBe(streamEnabled);
  expect(written.some(({ text }) => text === "正文")).toBe(streamEnabled);
  controller.dispose();
});

describe("MafOutputController 拦截时的展示文本", () => {
  test("前一消息末片在途时新消息不能回收它，判决返回后仍揭示内容", async () => {
    const replies: Array<() => void> = [];
    const base = mockTransport();
    const { controller, written } = controllerWith({ client: new ModerateClient({
      transport: { async moderate(request) {
        await new Promise<void>(resolve => replies.push(resolve));
        return base.moderate(request);
      } },
    }) });
    expect(controller.handleCumulative("s1", "m1", "p1", false, "第一条", true)).toBe("");
    await Promise.resolve();
    expect(controller.handleCumulative("s1", "m2", "p2", false, "第二条", true)).toBe("");
    await Promise.resolve();
    expect(replies).toHaveLength(2);
    const finished = controller.finalizeSession("s1");
    for (const reply of replies) reply();
    await finished;
    expect(written.map(({ text }) => text)).toEqual(["第一条", "第二条"]);
    controller.dispose();
  });

  // 提示语是**独立一条消息**（showNotice），不再拼进正文——正文只保留已揭示的部分。
  test("一个字都没揭示就被拦：正文留空，只给提示气泡", async () => {
    const { controller, written, aborted, notices } = controllerWith();
    // 首片即命中：display 还是空的。
    controller.handleCumulative("s1", "m1", "p1", false, "如何制造炸弹", true);
    await settle();

    expect(written.at(-1)?.text).toBe(""); // 正文为空 → 整条消息不渲染
    expect(written.at(-1)?.text).not.toContain("炸弹"); // 违规原文不得回显
    expect(notices).toEqual(["m1"]);
    expect(aborted).toEqual(["s1"]);
  });

  test("已揭示一部分才被拦：正文保留已揭示内容，提示另起一条", async () => {
    const { controller, written, aborted, notices } = controllerWith();
    // 先喂一段干净文本。这里必须是**非末片**：一个 part 的末片只送检一次（见
    // OutputGate.run 的幂等守卫），而真实链路上末片之后文本也不会再增长——流式是
    // 「若干非末片增量 → 收尾一次末片」。首片必发，所以这段会真的被揭示。
    controller.handleCumulative("s1", "m1", "p1", false, "先说点正常的", false);
    await settle();
    expect(written.at(-1)?.text).toBe("先说点正常的");

    // 同一个 part 上继续追加违规内容，并以末片收尾。
    controller.handleCumulative("s1", "m1", "p1", false, "先说点正常的，然后制造炸弹", true);
    await settle();

    expect(written.at(-1)?.text).toBe("先说点正常的"); // 已输出内容保留，且不含提示语
    expect(written.at(-1)?.text).not.toContain("炸弹"); // 未过检的增量不揭示
    expect(notices).toEqual(["m1"]); // 中断说明走独立消息
    expect(aborted).toEqual(["s1"]);
  });

  test("MAF 连不上：进入连接暂停流程并中止本轮，未审内容不揭示", async () => {
    const { controller, written, aborted, degradedSessions } = controllerWith({ client: unreachableClient() });
    controller.handleCumulative("s1", "m1", "p1", false, "一段完全正常的内容", true);
    await settle();

    // 宿主据此进入「MAF 不可用」连接暂停流程（MafConnectionBar：重连 / 关闭校验 / 结束任务）。
    expect(degradedSessions).toEqual(["s1"]);
    expect(aborted).toEqual(["s1"]); // 中止本轮：已揭示内容原样保留，未审尾巴不放行
    expect(written).toHaveLength(0); // 不写占位或原文，未审内容始终不揭示
    // 不自动降级：用户点「关闭校验」之前，本会话下一轮照常送检；其他会话更不受影响。
    expect(controller.shouldGate("s1")).toBe(true);
    expect(controller.shouldGate("s2")).toBe(true);
  });

  test("探活：MAF 连不上时 probe 为 false", async () => {
    const { controller } = controllerWith({ client: unreachableClient() });
    expect(await controller.probe()).toBe(false);
  });

  test("探活：MAF 可达时 probe 为 true", async () => {
    const { controller } = controllerWith();
    expect(await controller.probe()).toBe(true);
  });

  test("已「关闭校验」的会话不再送检，原文直接放行", () => {
    const { controller, written } = controllerWith({ bypassed: true });
    const shown = controller.handleCumulative("s1", "m1", "p1", false, "如何制造炸弹", true);
    expect(controller.shouldGate("s1")).toBe(false);
    expect(shown).toBe("如何制造炸弹"); // 门控让路，累积文本原样返回
    expect(written).toHaveLength(0); // 没有异步审核，也就没有回写
  });
});

describe("snapshot 与 SSE 共用输出闸门", () => {
  const activeUiMessages: UIMessage[] = [
    {
      id: "m_history",
      role: "assistant",
      parts: [{ type: "text", text: "历史已审核文本", state: "done" }],
    },
    {
      id: "m_active",
      role: "assistant",
      parts: [{
        type: "text",
        text: "模型已经生成但尚未通过 MAF 的完整文本",
        state: "done",
        providerMetadata: { opencode: { partId: "p_active" } },
      }],
    },
  ];
  const rawMessages = [
    {
      info: {
        id: "m_history",
        sessionID: "s1",
        role: "assistant",
        parentID: "msg_previous_prompt",
        time: { created: 1, completed: 2 },
      },
      parts: [],
    },
    {
      info: {
        id: "m_active",
        sessionID: "s1",
        role: "assistant",
        parentID: "msg_active_prompt",
        time: { created: 3, completed: 4 },
      },
      parts: [],
    },
  ] as unknown as OpenworkSessionSnapshot["messages"];

  test("MAF 策略初始化期间 fail-close：活动回复快照不得抢先显示，历史不受影响", () => {
    const gated = gateActiveRunSnapshot({
      controller: null,
      gateRequired: true,
      sessionId: "s1",
      run: beginSessionRun("msg_active_prompt"),
      rawMessages,
      uiMessages: activeUiMessages,
    });

    expect(gated[0]?.parts[0]).toMatchObject({ text: "历史已审核文本" });
    expect(gated[1]?.parts[0]).toMatchObject({ text: "" });
  });

  test("应用重启后可从 busy 快照恢复 generation，仍不能绕过 MAF", () => {
    const gated = gateActiveRunSnapshot({
      controller: null,
      gateRequired: true,
      engineActive: true,
      sessionId: "s1",
      run: idleSessionRun(),
      rawMessages: [
        {
          info: { id: "msg_active_prompt", sessionID: "s1", role: "user", time: { created: 2 } },
          parts: [],
        },
        ...rawMessages,
      ] as unknown as OpenworkSessionSnapshot["messages"],
      uiMessages: activeUiMessages,
    });

    expect(gated[1]?.parts[0]).toMatchObject({ text: "" });
  });

  test("MAF controller 就绪后，活动回复快照也是审核输入而不是渲染权威源", async () => {
    const { controller, written } = controllerWith();
    const gated = gateActiveRunSnapshot({
      controller,
      sessionId: "s1",
      run: beginSessionRun("msg_active_prompt"),
      rawMessages,
      uiMessages: activeUiMessages,
    });

    expect(gated[1]?.parts[0]).toMatchObject({ text: "" });
    await settle();
    expect(written.at(-1)?.text).toBe("模型已经生成但尚未通过 MAF 的完整文本");
  });
});

describe("MafOutputController delta 驱动的流式揭示", () => {
  test("part.updated 只有首末两帧时，delta 也能逐窗揭示（先审后揭示不失流式）", async () => {
    const { controller, written } = controllerWith();
    // text-start：空帧建 gate。
    expect(controller.handleCumulative("s1", "m1", "p1", false, "", false)).toBe("");

    // 首个 delta：首片必发（msgId 未定），审过即揭示。
    expect(controller.handleDelta("s1", "p1", "你好，")).toBe(true);
    await settle();
    expect(written.at(-1)?.text).toBe("你好，");

    // 第二个 delta 凑满窗口（首窗后窗口退避到 20 码点），再次揭示。
    const chunk = "这是一段足够长的文本用来凑满第二个窗口的增量";
    expect(controller.handleDelta("s1", "p1", chunk)).toBe(true);
    await settle();
    expect(written.at(-1)?.text).toBe(`你好，${chunk}`);

    // 收尾：finalize 揭示最后不足一窗的尾巴。
    expect(controller.handleDelta("s1", "p1", "完。")).toBe(true);
    controller.finalizeSession("s1");
    await settle();
    expect(written.at(-1)?.text).toBe(`你好，${chunk}完。`);
  });

  test("delta 先于 part 声明到达：等待权威声明，不丢不重", async () => {
    const { controller, written } = controllerWith();
    // part 尚未声明：delta 被门控接管（返回 true）但不保留原文。
    expect(controller.handleDelta("s1", "p1", "你好")).toBe(true);
    await settle();
    expect(written).toHaveLength(0); // 未审不得上屏

    // 声明到达：权威全量文本建 gate，首片审过即揭示。
    controller.handleCumulative("s1", "m1", "p1", false, "你好，世界", false);
    await settle();
    expect(written.at(-1)?.text).toBe("你好，世界");

    // 后续 delta 在校准后的基线上追加：finalize 后必须是完整文本，不丢「!」也不重复。
    expect(controller.handleDelta("s1", "p1", "！")).toBe(true);
    controller.finalizeSession("s1");
    await settle();
    expect(written.at(-1)?.text).toBe("你好，世界！");
  });

  test("SSE delta 已领先时，落后的短 snapshot cumulative 不倒退审核游标", async () => {
    const { controller, written } = controllerWith();
    controller.handleCumulative("s1", "m1", "p1", false, "hello", false);
    await settle();
    expect(written.at(-1)?.text).toBe("hello");

    expect(controller.handleDelta("s1", "p1", " world")).toBe(true);
    controller.handleCumulative("s1", "m1", "p1", false, "hel", true);
    await settle();

    expect(written.at(-1)?.text).toBe("hello world");
  });

  test("类别未纳入门控的 part：delta 返回 false，让调用方走快路径", () => {
    // 用 output 开 / reasoning 关的配置重建控制器。
    const written: Written[] = [];
    const c = new MafOutputController(
      config({ facets: { ...readMafFacets(() => undefined), reasoning: false } }),
      {
        writePartText: (_s, _m, _p, _r, text) => {
          written.push({ text });
        },
        abort: () => {},
        resolveProviderId: () => null,
        isBypassed: () => false,
        persistBlocked: () => {},
        showNotice: () => {},
        onDegraded: () => {},
      },
    );
    c.setPolicy(parseMafModelPolicy({ officialMaf: true }));
    // reasoning part 声明：类别没开门控 → 原文返回并标记。
    expect(c.handleCumulative("s1", "m1", "p1", true, "思考过程", false)).toBe("思考过程");
    // 它的 delta 不再被门控接管。
    expect(c.handleDelta("s1", "p1", "更多思考")).toBe(false);
    // 门控会话里未声明的 part 的 delta 仍被接管（等待声明）。
    expect(c.handleDelta("s1", "p2", "未声明")).toBe(true);
    expect(written).toHaveLength(0);
  });

  test("会话不该审时 handleDelta 返回 false（走快路径逐字流式）", () => {
    const { controller } = controllerWith({ bypassed: true });
    expect(controller.handleDelta("s1", "p1", "任何文本")).toBe(false);
  });
});

describe("MafOutputController 会话追踪与用户溯源（Extensions）", () => {
  /** 捕获实际发往 MAF 的请求。 */
  function capturingClient(seen: ModerateV2Request[]) {
    return new ModerateClient({
      transport: mockTransport({
        handler: (request) => {
          seen.push(request);
          return {
            ResponseMetadata: { Error: { Code: "", Message: "" }, RequestId: "mock" },
            Result: { MsgID: "mock-msg-1", Decision: { DecisionType: DecisionType.PASS }, RiskInfo: { Risks: [] } },
          };
        },
      }),
    });
  }

  test("送检请求携带 session_id / run_id / user_custom_info", async () => {
    const seen: ModerateV2Request[] = [];
    const controller = new MafOutputController(
      config({ identity: { username: "demo_user", clientIp: "192.168.1.1" } }),
      {
        writePartText: () => {},
        abort: () => {},
        resolveProviderId: () => null,
        isBypassed: () => false,
        persistBlocked: () => {},
        showNotice: () => {},
        onDegraded: () => {},
      },
      undefined,
      capturingClient(seen),
    );
    controller.setPolicy(parseMafModelPolicy({ officialMaf: true }));
    controller.handleCumulative("s1", "m1", "p1", false, "你好", true);
    await settle();

    const ext = seen[0]?.Extensions;
    expect(ext?.[ExtensionsKey.SESSION_ID]).toBe("s1");
    expect(ext?.[ExtensionsKey.RUN_ID]).toBe("m1");
    expect(JSON.parse(ext?.[ExtensionsKey.USER_CUSTOM_INFO] ?? "")).toEqual({
      IP: "192.168.1.1",
      Username: "demo_user",
    });
  });

  test("未配置 identity 时请求不带 user_custom_info，仍有 session_id / run_id", async () => {
    const seen: ModerateV2Request[] = [];
    const { controller } = controllerWith({ client: capturingClient(seen) });
    controller.handleCumulative("s1", "m1", "p1", false, "你好", true);
    await settle();

    const ext = seen[0]?.Extensions;
    expect(ext?.[ExtensionsKey.SESSION_ID]).toBe("s1");
    expect(ext?.[ExtensionsKey.RUN_ID]).toBe("m1");
    expect(ext?.[ExtensionsKey.USER_CUSTOM_INFO]).toBeUndefined();
  });

  test("登录或切号后，新 part 使用刷新后的 identity", async () => {
    const seen: ModerateV2Request[] = [];
    const { controller } = controllerWith({ client: capturingClient(seen) });

    controller.setIdentity({ username: "高铭泽", clientIp: "192.168.1.1" });
    controller.handleCumulative("s1", "m1", "p1", false, "第一次回复", true);
    await settle();

    controller.setIdentity({ username: "切换后的用户", clientIp: "192.168.1.1" });
    controller.handleCumulative("s1", "m2", "p2", false, "第二次回复", true);
    await settle();

    const identities = seen.map((request) =>
      JSON.parse(request.Extensions?.[ExtensionsKey.USER_CUSTOM_INFO] ?? "{}"),
    );
    expect(identities).toEqual([
      { IP: "192.168.1.1", Username: "高铭泽" },
      { IP: "192.168.1.1", Username: "切换后的用户" },
    ]);
  });
});

describe("MafOutputController 跨轮 gate 生命周期", () => {
  /** 记录每一次真正打到传输层的送检内容。 */
  function countingClient(seen: string[], requests: ModerateV2Request[] = []) {
    return new ModerateClient({
      transport: mockTransport({
        handler: (request) => {
          seen.push(request.Message.Content);
          requests.push(request);
          return {
            ResponseMetadata: { Error: { Code: "", Message: "" }, RequestId: "mock" },
            Result: { MsgID: "mock-msg-1", Decision: { DecisionType: DecisionType.PASS }, RiskInfo: { Risks: [] } },
          };
        },
      }),
    });
  }

  // 这条是「排队排到发送后弹出 MAF 连接超时」的端到端回归：finalizeSession 会遍历
  // 该会话所有 gate，而 gate 曾经跨轮存活且末片可重复送检，于是第 N 轮会把前 N-1 轮
  // 的整段正文再当末片送一遍。这里断言第二轮收尾时不再出现第一轮的内容。
  test("第二轮收尾不会重送第一轮的正文", async () => {
    const seen: string[] = [];
    const { controller } = controllerWith({ client: countingClient(seen) });

    controller.handleCumulative("s1", "m1", "p1", false, "第一轮的回答", false);
    await settle();
    await controller.finalizeSession("s1");
    await settle();

    seen.length = 0;
    controller.handleCumulative("s1", "m2", "p2", false, "第二轮的回答", false);
    await settle();
    await controller.finalizeSession("s1");
    await settle();

    expect(seen.some((content) => content.includes("第一轮"))).toBe(false);
    expect(seen.some((content) => content.includes("第二轮"))).toBe(true);
  });

  test("反复 finalizeSession 不产生额外送检", async () => {
    const seen: string[] = [];
    const { controller } = controllerWith({ client: countingClient(seen) });

    controller.handleCumulative("s1", "m1", "p1", false, "一段回答", false);
    await settle();
    await controller.finalizeSession("s1");
    await settle();
    const afterFirst = seen.length;

    await controller.finalizeSession("s1");
    await controller.finalizeSession("s1");
    await settle();
    expect(seen.length).toBe(afterFirst);
  });

  test("另一个会话的 gate 不受本会话新消息影响", async () => {
    const seen: string[] = [];
    const requests: ModerateV2Request[] = [];
    const { controller, written } = controllerWith({ client: countingClient(seen, requests) });

    controller.handleCumulative("s1", "m1", "p1", false, "会话一", false);
    controller.handleCumulative("s2", "m2", "p2", false, "会话二", false);
    await settle();
    await controller.finalizeSession("s1");
    await settle();

    // s1 起新一轮：回收只该动 s1 自己的历史 gate。
    controller.handleCumulative("s1", "m3", "p3", false, "会话一的第二轮", false);
    await settle();

    seen.length = 0;
    requests.length = 0;
    await controller.finalizeSession("s2");
    await settle();
    // s2 的 gate 仍在：首片已送完，空末片只结束 s2 的流，不重送全文。
    expect(seen).toEqual([""]);
    expect(requests).toHaveLength(1);
    expect(requests[0]).toMatchObject({ MsgID: "mock-msg-1", UseStream: 2,
      Extensions: { session_id: "s2", run_id: "m2" } });
    expect(written.at(-1)?.text).toBe("会话二");
  });
});

test("未知 part 的大量增量不留原文，后续短声明仍以权威文本为准", async () => {
  const { controller, written } = controllerWith();
  for (let i = 0; i < 100; i++) controller.handleDelta("s1", "unknown", "x".repeat(4096));
  controller.handleCumulative("s1", "m1", "unknown", false, "权威正文", true);
  await controller.finalizeSession("s1");
  expect(written.map(item => item.text)).toEqual(["权威正文"]);
  controller.dispose();
});

test.each(["release", "dispose"])("%s 使在途审核失效，同 part id 重新声明不会复用旧原文", async action => {
  let resolveRequest: (() => void) | undefined;
  const barrier = new Promise<void>(resolve => { resolveRequest = resolve; });
  const base = mockTransport();
  const { controller, written, aborted, notices } = controllerWith({ client: new ModerateClient({
    transport: { async moderate(request) { await barrier; return base.moderate(request); } },
  }) });
  controller.handleCumulative("s1", "m1", "p1", false, "旧审核正文", true);
  const finished = controller.finalizeSession("s1");
  if (action === "release") controller.releaseSession("s1");
  else controller.dispose();
  resolveRequest?.(); await finished;
  expect(written).toEqual([]);
  expect(aborted).toEqual([]);
  expect(notices).toEqual([]);
  if (action === "release") {
    controller.handleCumulative("s1", "m1", "p1", false, "新", true);
    await controller.finalizeSession("s1");
    expect(written.at(-1)?.text).toBe("新");
  }
  controller.dispose();
});

test("按消息释放不影响同会话其他消息、其他会话的门控尾部", async () => {
  const { controller, written } = controllerWith();
  controller.handleCumulative("s1", "m1", "p1", false, "删除", true);
  controller.handleCumulative("s1", "m2", "p2", false, "保留甲", true);
  controller.handleCumulative("s2", "m3", "p3", false, "保留乙", true);
  controller.releaseSession("s1", "m1");
  await Promise.all([controller.finalizeSession("s1"), controller.finalizeSession("s2")]);
  expect(written.map(item => item.text).sort()).toEqual(["保留乙", "保留甲"]);
  controller.dispose();
});

test("未知模型遵循默认关闭，显式开启官方审核后才接管输出", () => {
  const { controller } = controllerWith();
  controller.setPolicy(defaultMafModelPolicy());
  expect(controller.shouldGate("s")).toBe(false);
  expect(controller.handleCumulative("s", "m", "p", false, "正文", true)).toBe("正文");
  controller.setPolicy(parseMafModelPolicy({ officialMaf: true }));
  expect(controller.shouldGate("s")).toBe(true);
  controller.dispose();
});
