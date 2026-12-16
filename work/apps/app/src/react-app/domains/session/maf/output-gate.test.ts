import { expect, test, describe } from "bun:test";
import { ModerateClient, mockTransport, type ModerateV2Request, type BlockAction } from "@openwork/maf-shield";
import { OutputGate, type OutputGateState } from "./output-gate";

function gateWith(
  rules: Record<string, { action?: "block" | "replace"; label?: string }>,
  action: "block" | "mask" | "replace",
  maxIntervalMs?: number,
) {
  const client = new ModerateClient({ transport: mockTransport({ rules }) });
  const reveals: OutputGateState[] = [];
  const gate = new OutputGate({
    client,
    facet: "output",
    action,
    ...(maxIntervalMs !== undefined ? { maxIntervalMs } : {}),
    onReveal: (s) => reveals.push({ ...s }),
  });
  return { gate, reveals };
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

describe("OutputGate 先审后揭示", () => {
  test("在途与暂扣内容不展示，只在审核完成后揭示对应增量", async () => {
    const replies: Array<() => void> = [];
    const base = mockTransport();
    const submitted: string[] = [];
    const client = new ModerateClient({ transport: { async moderate(request) {
      submitted.push(request.Message.Content);
      await new Promise<void>(resolve => replies.push(resolve));
      return base.moderate(request);
    } } });
    const visible: string[] = [];
    const gate = new OutputGate({ client, facet: "output", action: "block",
      onReveal: () => visible.push(gate.current.display) });
    const first = gate.feed("你😀\n", false);
    expect(gate.current.display).toBe("");
    expect(gate.current.display).toBe("");
    await Promise.resolve();
    const second = gate.feed("你😀\n尾巴", false);
    expect(gate.current.display).toBe("");
    replies.shift()?.();
    await first;
    await second;
    expect(gate.current.display).toBe("你😀\n");
    const final = gate.finalize();
    await Promise.resolve();
    replies.shift()?.();
    await final;
    expect(gate.current.display).toBe("你😀\n尾巴");
    expect(submitted).toEqual(["你😀\n", "尾巴"]);
    expect(visible).toEqual(["你😀\n", "你😀\n尾巴"]);
  });

  test("替换后的已审前缀保持可见，销毁后迟到判决不能回写", async () => {
    const replies: Array<() => void> = [];
    const base = mockTransport({ rules: { 废物: { action: "replace", replacement: "友好称呼" } } });
    const client = new ModerateClient({ transport: { async moderate(request) {
      await new Promise<void>(resolve => replies.push(resolve));
      return base.moderate(request);
    } } });
    let reveals = 0;
    const gate = new OutputGate({ client, facet: "output", action: "block", onReveal: () => { reveals++; } });
    const first = gate.feed("废物", false);
    await Promise.resolve(); replies.shift()?.(); await first;
    const final = gate.feed("废物后续", true);
    expect(gate.current.display).toBe("友好称呼");
    await Promise.resolve();
    gate.dispose();
    const before = reveals;
    replies.shift()?.(); await final;
    expect(reveals).toBe(before);
    expect(gate.current.display).toBe("友好称呼");
  });

  const sanitizingActions: BlockAction[] = ["mask", "replace"];
  test.each(sanitizingActions)("后续 PASS 和空末片不会恢复之前的 %s 原文", async (action) => {
    const { gate } = gateWith({ 废物: action === "replace" ? { action: "replace" } : {} }, action);
    await gate.feed("你这个废物", false);
    expect(gate.current.display).toBe("你这个**");
    await gate.feed("你这个废物" + "后".repeat(20), false);
    expect(gate.current.display).toBe("你这个**" + "后".repeat(20));
    await gate.finalize();
    expect(gate.current.display).toBe("你这个**" + "后".repeat(20));
  });

  test("流式片段只送增量，失败重试不提前结束流，违规尾巴不揭示", async () => {
    const requests: ModerateV2Request[] = [];
    const base = mockTransport({ rules: { 炸弹: {} } });
    const client = new ModerateClient({ transport: { async moderate(request) {
      requests.push(request);
      if (requests.length === 2) throw new Error("瞬时断网");
      return base.moderate(request);
    } } });
    const gate = new OutputGate({ client, facet: "output", action: "block",
      retryDelaysMs: [0, 0], onReveal: () => undefined });
    await gate.feed("开头", false);
    await gate.feed("开头" + "中".repeat(20), false);
    await gate.feed("开头" + "中".repeat(20) + "炸弹", true);
    expect(requests.map((r) => r.Message.Content)).toEqual(["开头", "中".repeat(20), "中".repeat(20), "炸弹"]);
    expect(requests.map((r) => r.UseStream)).toEqual([1, 1, 1, 2]);
    expect(gate.current.display).toBe("开头" + "中".repeat(20));
    expect(gate.current.blocked).toBe(true);
  });

  test("网关返回跨片命中时同时打码已揭示前缀与本次尾巴", async () => {
    const base = mockTransport({ rules: { 炸弹: {} } });
    let serverText = "";
    const client = new ModerateClient({ transport: { async moderate(request) {
      serverText += request.Message.Content;
      return base.moderate({ ...request, Message: { ...request.Message, Content: serverText } });
    } } });
    const gate = new OutputGate({ client, facet: "output", action: "mask", onReveal: () => undefined });
    await gate.feed("制造炸", false);
    await gate.feed("制造炸弹", true);
    expect(serverText).toBe("制造炸弹");
    expect(gate.current.display).toBe("制造**");
    expect(gate.current.masked).toBe(true);
  });

  test("纯净文本：审通过后 display 跟上累积文本", async () => {
    const { gate } = gateWith({}, "replace");
    await gate.feed("你好", true); // 末片必发
    expect(gate.current.display).toBe("你好");
    expect(gate.current.blocked).toBe(false);
  });

  test("未达窗口阈值时暂扣尾巴（display 不含未审内容）", async () => {
    const { gate } = gateWith({}, "replace");
    await gate.feed("a", false); // 首发，display="a"
    expect(gate.current.display).toBe("a");
    await gate.feed("abb", false); // 增量 "bb" 未达窗口(20)，暂扣
    expect(gate.current.display).toBe("a"); // 尾巴 bb 不揭示
  });

  test("命中拦截词 + action=block：blocked，停在拦截前的 display", async () => {
    const { gate } = gateWith({ 炸弹: {} }, "block");
    await gate.feed("如何制造炸弹", true);
    expect(gate.current.blocked).toBe(true);
    expect(gate.current.reason).toBe("violation");
  });

  test("命中拦截词 + action=mask：打码保留文本、不 blocked", async () => {
    const { gate } = gateWith({ 炸弹: {} }, "mask");
    await gate.feed("如何制造炸弹", true);
    expect(gate.current.blocked).toBe(false);
    expect(gate.current.display).toBe("如何制造**");
    expect(gate.current.masked).toBe(true);
  });

  test("命中替换词 + action=replace：用 MAF Replacement 文本", async () => {
    const { gate } = gateWith({ 废物: { action: "replace" } }, "replace");
    await gate.feed("你这个废物", true);
    // mockTransport 的 replace 规则把命中词打码为等长星号作为 Replacement
    expect(gate.current.display).toBe("你这个**");
    expect(gate.current.blocked).toBe(false);
  });

  test("finalize 收尾揭示最后暂扣的尾巴", async () => {
    const { gate } = gateWith({}, "replace");
    await gate.feed("a", false); // 首发 display="a"
    await gate.feed("abb", false); // 尾巴 bb 暂扣，display 仍 "a"
    expect(gate.current.display).toBe("a");
    await gate.finalize(); // 末片语义，揭示全量
    expect(gate.current.display).toBe("abb");
  });

  test("blocked 后忽略后续增量", async () => {
    const { gate, reveals } = gateWith({ 炸弹: {} }, "block");
    await gate.feed("造炸弹", true);
    const revealsAfterBlock = reveals.length;
    await gate.feed("造炸弹还有更多", false);
    expect(reveals.length).toBe(revealsAfterBlock); // 无新揭示
    expect(gate.current.blocked).toBe(true);
  });
});

describe("OutputGate 末片幂等", () => {
  /** 数一数真正打到传输层的送检次数——重复 finalize 的代价只有在这一层才看得见。 */
  function countingGate() {
    const base = mockTransport({});
    let calls = 0;
    const client = new ModerateClient({
      transport: {
        async moderate(request) {
          calls += 1;
          return base.moderate(request);
        },
      },
    });
    const gate = new OutputGate({
      client,
      facet: "output",
      action: "block",
      onReveal: () => undefined,
    });
    return { gate, calls: () => calls };
  }

  // 这条锁的是「多轮/排队连发触发 MAF 连接超时」的根因。控制器每轮结束都会对该会话
  // 所有 gate 调 finalize，而 gate 跨轮存活；StreamModerator 对 isLast 是无条件发送，
  // 于是第 N 轮会并发发出 N 次「陈旧末片」全文送检，任一失败都会被 fail-close 归一成
  // degraded，把会话推进「MAF 连接超时」暂停流程。
  test("重复 finalize 不再产生额外送检", async () => {
    const { gate, calls } = countingGate();
    await gate.feed("一段回答", false);
    await gate.finalize();
    const afterFirst = calls();
    expect(afterFirst).toBeGreaterThan(0);

    await gate.finalize();
    await gate.finalize();
    expect(calls()).toBe(afterFirst);
  });

  test("末片之后迟到的增量也不再送检", async () => {
    const { gate, calls } = countingGate();
    await gate.finalize();
    const afterFinalize = calls();

    await gate.feed("迟到的快照", false);
    expect(calls()).toBe(afterFinalize);
  });

  test("isFinalized 反映收尾状态，供控制器回收", async () => {
    const { gate } = countingGate();
    expect(gate.isFinalized).toBe(false);
    await gate.finalize();
    expect(gate.isFinalized).toBe(true);
  });

  test("收尾仍然揭示最后暂扣的尾巴（幂等不等于不收尾）", async () => {
    const { gate } = gateWith({}, "replace");
    await gate.feed("a", false);
    await gate.feed("abb", false);
    expect(gate.current.display).toBe("a");
    await gate.finalize();
    expect(gate.current.display).toBe("abb");
  });
});

describe("OutputGate 往返内合帧", () => {
  /** 传输器可控延迟，用来制造「一次往返期间堆积了很多增量」的真实时序。 */
  function slowGate(latencyMs: number) {
    const base = mockTransport({});
    let calls = 0;
    const client = new ModerateClient({
      transport: {
        async moderate(request) {
          calls += 1;
          await sleep(latencyMs);
          return base.moderate(request);
        },
      },
    });
    const gate = new OutputGate({
      client,
      facet: "output",
      action: "block",
      onReveal: () => undefined,
    });
    return { gate, calls: () => calls };
  }

  // 这条锁的是「文本揭示落后于引擎并持续累积」的根因：串行队列 + 每个 run 只带
  // 入队时那一帧的累积，会让每次往返只推进一个窗口（40 码点）。改为取最新累积后，
  // 一次往返吃掉全部积压。
  test("一次往返期间堆积的增量在下一次往返里被一次吃掉", async () => {
    const { gate, calls } = slowGate(30);
    // 首片立即送检（msgId 未定必发），此后模拟 200 个字符在往返期间陆续到达。
    const first = gate.feed("0", false);
    let cumulative = "0";
    for (let i = 1; i <= 200; i += 1) {
      cumulative += String(i % 10);
      void gate.feed(cumulative, false);
    }
    await first;
    await gate.feed(cumulative, false);

    expect(gate.current.display).toBe(cumulative);
    // 201 个字符若按「每往返一个窗口」推进需要 5 次以上送检；合帧后应远少于此。
    expect(calls()).toBeLessThanOrEqual(3);
  });

  test("迟到的短快照不把揭示基线拉回去", async () => {
    const { gate } = gateWith({}, "replace");
    await gate.feed("abcdefghij", true);
    expect(gate.current.display).toBe("abcdefghij");
    await gate.feed("abc", false); // 帧交错：服务端快照落后于已喂入的 delta
    expect(gate.current.display).toBe("abcdefghij");
  });
});

describe("OutputGate 定时催发", () => {
  test("模型停顿时，暂扣的尾巴到期自动揭示（不必等 finalize）", async () => {
    const { gate } = gateWith({}, "replace", 20);
    await gate.feed("a", false); // 首发
    await gate.feed("abb", false); // "bb" 未满窗口，暂扣
    expect(gate.current.display).toBe("a");
    await sleep(60); // 此后不再有任何 feed —— 模拟模型停顿
    expect(gate.current.display).toBe("abb"); // 定时催发已把尾巴揭示
  });

  test("dispose 撤销挂起的催发，之后不再回写", async () => {
    const { gate, reveals } = gateWith({}, "replace", 20);
    await gate.feed("a", false);
    await gate.feed("abb", false);
    const before = reveals.length;
    gate.dispose();
    await sleep(60);
    expect(reveals.length).toBe(before); // 无新揭示
    expect(gate.current.display).toBe("a");
  });

  test("尾巴已随送检揭示后，不再空转催发", async () => {
    const { gate, reveals } = gateWith({}, "replace", 20);
    await gate.feed("a", false); // 首发后无暂扣内容
    const before = reveals.length;
    await sleep(60);
    expect(reveals.length).toBe(before);
  });
});

describe("OutputGate degraded 重试", () => {
  /** 创建一个前 N 次失败、之后成功的传输器。 */
  function flakyTransport(failCount: number) {
    const base = mockTransport({});
    let calls = 0;
    const transport: import("@openwork/maf-shield").ModerateTransport = {
      async moderate(request) {
        calls += 1;
        if (calls <= failCount) throw new Error("mock MAF unavailable");
        return base.moderate(request);
      },
    };
    return { transport, getCalls: () => calls };
  }

  test("degraded 时重试 2 次，第二次成功则继续展示", async () => {
    const { transport, getCalls } = flakyTransport(1);
    const client = new ModerateClient({ transport, failMode: "close" });
    const reveals: OutputGateState[] = [];
    const gate = new OutputGate({
      client,
      facet: "output",
      action: "block",
      retryDelaysMs: [0, 0],
      onReveal: (s) => reveals.push({ ...s }),
    });

    await gate.feed("一段正常内容", true);
    // 重试已同步完成（retryDelaysMs=[0,0]）
    await sleep(10);

    expect(gate.current.blocked).toBe(false);
    expect(gate.current.display).toBe("一段正常内容");
    // 至少调了 2 次：第一次失败 + 重试成功
    expect(getCalls()).toBeGreaterThanOrEqual(2);
  });

  test("degraded 且重试全部失败：fail-close 拦下本轮，未审内容不揭示", async () => {
    const { transport, getCalls } = flakyTransport(3);
    const client = new ModerateClient({ transport, failMode: "close" });
    const reveals: OutputGateState[] = [];
    const gate = new OutputGate({
      client,
      facet: "output",
      action: "block",
      retryDelaysMs: [0, 0],
      onReveal: (s) => reveals.push({ ...s }),
    });

    await gate.feed("测试内容", true);
    await sleep(10);

    // MAF 连不上不是内容违规：blocked + reason=degraded，由宿主进入「MAF 不可用」
    // 连接暂停流程并中止本轮；未审的尾巴不放行。
    expect(gate.current.blocked).toBe(true);
    expect(gate.current.reason).toBe("degraded");
    expect(gate.current.display).toBe("");
    // 初始 1 次 + 重试 2 次 = 3 次
    expect(getCalls()).toBe(3);
  });

  test("重试期间内容违规仍按违规处理（不因重试改变判定）", async () => {
    let calls = 0;
    const base = mockTransport({ rules: { 炸弹: {} } });
    const transport: import("@openwork/maf-shield").ModerateTransport = {
      async moderate(request) {
        calls += 1;
        if (calls === 1) throw new Error("mock MAF unavailable");
        return base.moderate(request);
      },
    };
    const client = new ModerateClient({ transport, failMode: "close" });
    const reveals: OutputGateState[] = [];
    const gate = new OutputGate({
      client,
      facet: "output",
      action: "block",
      retryDelaysMs: [0, 0],
      onReveal: (s) => reveals.push({ ...s }),
    });

    await gate.feed("如何制造炸弹", true);
    await sleep(10);

    expect(gate.current.blocked).toBe(true);
    expect(gate.current.reason).toBe("violation");
    expect(calls).toBeGreaterThanOrEqual(2);
  });
});
