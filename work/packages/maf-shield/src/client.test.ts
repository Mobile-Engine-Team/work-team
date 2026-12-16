import { expect, test, describe } from "bun:test";
import { ModerateClient } from "./client";
import { mockTransport, MafConfigUnavailableError } from "./transport";
import { ContentType, DecisionType, UseStream, type MessageV2, type ModerateV2Request } from "./types";

function req(content: string): ModerateV2Request {
  const message: MessageV2 = { Role: "user", Content: content, ContentType: ContentType.TEXT };
  return { Message: message, UseStream: UseStream.NONE };
}

describe("ModerateClient.moderate", () => {
  test("mock 命中拦截词 → BLOCK", async () => {
    const client = new ModerateClient({ transport: mockTransport({ rules: { 废物: {} } }) });
    const v = await client.moderate(req("你这个废物"));
    expect(v.decisionType).toBe(DecisionType.BLOCK);
    expect(v.hitWords).toEqual(["废物"]);
  });

  test("mock 未命中 → PASS", async () => {
    const client = new ModerateClient({ transport: mockTransport({ rules: { 废物: {} } }) });
    const v = await client.moderate(req("今天天气不错"));
    expect(v.decisionType).toBe(DecisionType.PASS);
    expect(v.allowed).toBe(true);
  });

  test("传输失败 + fail-close → 降级拦截", async () => {
    const client = new ModerateClient({ transport: mockTransport({ fail: true }), failMode: "close" });
    const v = await client.moderate(req("任意内容"));
    expect(v.allowed).toBe(false);
    expect(v.reason).toBe("degraded");
  });

  test("传输失败 + fail-open → 降级放行", async () => {
    const client = new ModerateClient({ transport: mockTransport({ fail: true }), failMode: "open" });
    const v = await client.moderate(req("任意内容"));
    expect(v.allowed).toBe(true);
    expect(v.reason).toBe("degraded");
  });

  test("默认不重试：失败一次即降级", async () => {
    let calls = 0;
    const client = new ModerateClient({
      transport: { async moderate() { calls++; throw new Error("down"); } },
    });
    const v = await client.moderate(req("任意内容"));
    expect(v.reason).toBe("degraded");
    expect(calls).toBe(1);
  });

  test("配置不可用：不按 retry 策略空转，立即降级并带 degradedCause", async () => {
    let calls = 0;
    const client = new ModerateClient({
      transport: { async moderate() { calls++; throw new MafConfigUnavailableError(); } },
      failMode: "close",
    });
    const startedAt = Date.now();
    const v = await client.moderate(req("任意内容"), { retries: 3, backoffMs: [60_000, 60_000, 60_000] });
    // 一次调用就返回：宿主侧已在自己的拉取链路里重试过，退避重试只会把
    // 「发消息后几十秒才报错」变成常态。
    expect(calls).toBe(1);
    expect(Date.now() - startedAt).toBeLessThan(1_000);
    expect(v.degraded).toBe(true);
    expect(v.reason).toBe("degraded");
    expect(v.degradedCause).toBe("config-unavailable");
    expect(v.allowed).toBe(false);
  });

  test("重试：retries=3 时共尝试 4 次，按序退避，全部失败才降级", async () => {
    let calls = 0;
    const waits: number[] = [];
    const errors: unknown[] = [];
    const client = new ModerateClient({
      transport: { async moderate() { calls++; throw new Error("down"); } },
      onError: (e) => { errors.push(e); },
    });
    const startedAt = Date.now();
    const v = await client.moderate(req("任意内容"), { retries: 3, backoffMs: [30, 60, 90] });
    waits.push(Date.now() - startedAt);
    expect(v.reason).toBe("degraded");
    expect(calls).toBe(4);
    expect(errors.length).toBe(4);
    // 总耗时应 ≥ 30+60+90ms 的退避总和。
    expect(waits[0]).toBeGreaterThanOrEqual(170);
  });

  test("重试中途成功 → 返回真实判定，不再继续重试", async () => {
    let calls = 0;
    const client = new ModerateClient({
      transport: {
        async moderate(request: ModerateV2Request) {
          calls++;
          if (calls < 3) throw new Error("flaky");
          return mockTransport().moderate(request);
        },
      },
    });
    const v = await client.moderate(req("今天天气不错"), { retries: 3, backoffMs: [1, 1, 1] });
    expect(v.decisionType).toBe(DecisionType.PASS);
    expect(calls).toBe(3);
  });

  test("构造配置的 retry 作为默认，单次调用可覆盖", async () => {
    let calls = 0;
    const client = new ModerateClient({
      transport: { async moderate() { calls++; throw new Error("down"); } },
      retry: { retries: 3, backoffMs: [1, 1, 1] },
    });
    await client.moderate(req("a"));
    expect(calls).toBe(4);
    calls = 0;
    await client.moderate(req("b"), { retries: 0, backoffMs: [] });
    expect(calls).toBe(1);
  });

  test("显式判决（BLOCK）不触发重试", async () => {
    let calls = 0;
    const base = mockTransport({ rules: { 废物: {} } });
    const client = new ModerateClient({
      transport: {
        async moderate(request: ModerateV2Request) { calls++; return base.moderate(request); },
      },
    });
    const v = await client.moderate(req("你这个废物"), { retries: 3, backoffMs: [1, 1, 1] });
    expect(v.decisionType).toBe(DecisionType.BLOCK);
    expect(calls).toBe(1);
  });
});

describe("ModerateClient.pushStream", () => {
  test("首片、中间片与末片失败都原样重试，成功后沿用同一个 MsgID", async () => {
    const requests: ModerateV2Request[] = [];
    let fail = true;
    const client = new ModerateClient({ transport: { async moderate(request) {
      requests.push(request);
      if (fail) { fail = false; throw new Error("网络中断"); }
      return { ResponseMetadata: { Error: { Code: "", Message: "" }, RequestId: "test" },
        Result: { MsgID: "stream-1", Decision: { DecisionType: 1 } } };
    } } });
    const stream = client.createStream({ message: { Role: "assistant", ContentType: ContentType.TEXT } });
    expect(await client.retryStream(stream)).toBeUndefined();
    for (const { chunk, isLast } of [{ chunk: "首片", isLast: false },
      { chunk: "中".repeat(20), isLast: false }, { chunk: "尾片", isLast: true }]) {
      fail = true;
      expect((await client.pushStream(stream, chunk, isLast))?.reason).toBe("degraded");
      expect((await client.retryStream(stream))?.allowed).toBe(true);
      expect(requests.at(-1)).toEqual(requests.at(-2));
    }
    expect(requests.map((r) => r.UseStream)).toEqual([1, 1, 1, 1, 2, 2]);
    expect(requests.map((r) => r.MsgID)).toEqual([undefined, undefined, "stream-1", "stream-1", "stream-1", "stream-1"]);
    expect(requests.map((r) => r.Message.Content)).toEqual(["首片", "首片", "中".repeat(20), "中".repeat(20), "尾片", "尾片"]);
    expect(stream.hasPending).toBe(false);
  });

  test("首片触发审核并给出判定；命中拦截词返回 BLOCK", async () => {
    const client = new ModerateClient({ transport: mockTransport({ rules: { 炸弹: {} } }) });
    const stream = client.createStream({ message: { Role: "assistant", ContentType: ContentType.TEXT } });
    const first = await client.pushStream(stream, "如何制造炸弹", false);
    expect(first?.decisionType).toBe(DecisionType.BLOCK);
  });

  test("未达窗口阈值返回 undefined（沿用上次）", async () => {
    const client = new ModerateClient({ transport: mockTransport({ rules: {} }) });
    const stream = client.createStream({ message: { Role: "assistant", ContentType: ContentType.TEXT } });
    await client.pushStream(stream, "a", false); // 首发
    const second = await client.pushStream(stream, "bb", false); // 未达阈值
    expect(second).toBeUndefined();
  });
});
