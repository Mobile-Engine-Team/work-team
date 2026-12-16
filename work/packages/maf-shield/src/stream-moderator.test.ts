import { expect, test, describe } from "bun:test";
import { StreamModerator } from "./stream-moderator";
import { UseStream } from "./types";

function newSm() {
  return new StreamModerator({ message: { Role: "assistant", ContentType: 1 }, scene: "app-1" });
}

/** 带可控时钟的实例，用于验证时间触发。返回状态机与推进时钟的句柄。 */
function newClockedSm() {
  let clock = 1_000;
  const sm = new StreamModerator({
    message: { Role: "assistant", ContentType: 1 },
    now: () => clock,
  });
  return { sm, advance: (ms: number) => { clock += ms; } };
}

const RESPONSE = {
  ResponseMetadata: { Error: { Code: "", Message: "" }, RequestId: "x" },
  Result: { MsgID: "srv-1" },
};

describe("StreamModerator 窗口算法", () => {
  test("Unicode 增量拼接等于原文，空末片不重复全文，空 part 不送检", () => {
    const sm = newSm();
    expect(sm.push("", false).shouldSend).toBe(false);
    expect(sm.push("", true).shouldSend).toBe(false);
    const requests = [];
    for (const chunk of ["首🙂", "中😀".repeat(10), "尾🚀"]) {
      const result = sm.push(chunk, false);
      if (result.shouldSend) {
        requests.push(result.request);
        sm.onResponse(RESPONSE);
      }
    }
    const last = sm.push("", true);
    if (last.shouldSend) requests.push(last.request);
    expect(requests.map((r) => r.Message.Content)).toEqual(["首🙂", "中😀".repeat(10), "尾🚀"]);
    expect(requests.map((r) => r.Message.Content).join("")).toBe("首🙂" + "中😀".repeat(10) + "尾🚀");
    const onlyFirst = newSm();
    onlyFirst.push("已送完", false);
    onlyFirst.onResponse(RESPONSE);
    const emptyLast = onlyFirst.push("", true);
    expect(emptyLast.shouldSend).toBe(true);
    if (emptyLast.shouldSend) expect(emptyLast.request).toMatchObject({
      Message: { Content: "" }, UseStream: 2, MsgID: "srv-1",
    });
  });

  test("首片必发，且携带 UseStream=1、无 MsgID", () => {
    const sm = newSm();
    const r = sm.push("a", false);
    expect(r.shouldSend).toBe(true);
    if (r.shouldSend) {
      expect(r.request.Message.Content).toBe("a");
      expect(r.request.UseStream).toBe(UseStream.STREAMING);
      expect(r.request.MsgID).toBeUndefined();
      expect(r.request.Scene).toBe("app-1");
    }
  });

  test("首发后回填 MsgID，后续请求携带之", () => {
    const sm = newSm();
    sm.push("a", false); // 首发
    sm.onResponse({ ResponseMetadata: { Error: { Code: "", Message: "" }, RequestId: "x" }, Result: { MsgID: "srv-1" } });
    // 首发后窗口=20；喂满 20 码点触发下一次发送
    const r = sm.push("x".repeat(20), false);
    expect(r.shouldSend).toBe(true);
    if (r.shouldSend) {
      expect(r.request.MsgID).toBe("srv-1");
      expect(r.request.Message.Content).toBe("x".repeat(20));
    }
  });

  test("未达窗口阈值不发送，暂存未审增量", () => {
    const sm = newSm();
    sm.push("a", false); // 首发（窗口→20）
    sm.onResponse({ ResponseMetadata: { Error: { Code: "", Message: "" }, RequestId: "x" }, Result: { MsgID: "s" } });
    const r = sm.push("bb", false); // sendLen=2 < 20
    expect(r.shouldSend).toBe(false);
    expect(sm.hasPending).toBe(true);
    const last = sm.push("", true);
    expect(last.shouldSend).toBe(true);
    if (last.shouldSend) expect(last.request.Message.Content).toBe("bb");
  });

  test("末片必发且 UseStream=2，只发送未送检的尾巴", () => {
    const sm = newSm();
    sm.push("a", false);
    sm.onResponse({ ResponseMetadata: { Error: { Code: "", Message: "" }, RequestId: "x" }, Result: { MsgID: "s" } });
    sm.push("bb", false); // 不发
    const r = sm.push("c", true); // 末片
    expect(r.shouldSend).toBe(true);
    if (r.shouldSend) {
      expect(r.request.UseStream).toBe(UseStream.LAST);
      expect(r.request.Message.Content).toBe("bbc");
      expect(r.request.MsgID).toBe("s");
      expect(sm.hasPending).toBe(false);
    }
  });

  test("窗口指数退避：10→20→40", () => {
    const sm = newSm();
    sm.push("a", false); // 首发（!msgId），窗口 10→20
    sm.onResponse({ ResponseMetadata: { Error: { Code: "", Message: "" }, RequestId: "x" }, Result: { MsgID: "s" } });
    // 19 码点 < 20，不发
    expect(sm.push("y".repeat(19), false).shouldSend).toBe(false);
    // 再 1 码点，sendLen=20 >= 20，发送，窗口 20→40
    expect(sm.push("z", false).shouldSend).toBe(true);
    // 39 < 40 不发
    expect(sm.push("y".repeat(39), false).shouldSend).toBe(false);
    // 补到 40，发送
    expect(sm.push("z", false).shouldSend).toBe(true);
  });

  test("退避封顶在 40：不再翻倍到 80", () => {
    const sm = newSm();
    sm.push("a", false); // 首发，窗口 10→20
    sm.onResponse(RESPONSE);
    expect(sm.push("y".repeat(20), false).shouldSend).toBe(true); // 窗口 20→40
    expect(sm.push("y".repeat(40), false).shouldSend).toBe(true); // 窗口 40→40（封顶）
    // 若仍在翻倍，此处阈值应为 80，39 码点后再补 1 不会发送。
    expect(sm.push("y".repeat(39), false).shouldSend).toBe(false);
    expect(sm.push("z", false).shouldSend).toBe(true);
  });
});

describe("StreamModerator 时间触发", () => {
  test("距上次送检超过阈值，未满窗口也发送", () => {
    const { sm, advance } = newClockedSm();
    sm.push("a", false); // 首发
    sm.onResponse(RESPONSE);
    expect(sm.push("bb", false).shouldSend).toBe(false); // 2 码点，远未满窗
    advance(400);
    expect(sm.push("c", false).shouldSend).toBe(true);
  });

  test("没有暂扣内容时，光是时间到了不触发空转送检", () => {
    const { sm, advance } = newClockedSm();
    sm.push("a", false); // 首发，sendLen 归零
    sm.onResponse(RESPONSE);
    advance(10_000);
    expect(sm.push("", false).shouldSend).toBe(false);
  });

  test("空增量探针可在时间到期后揭示暂扣的尾巴", () => {
    const { sm, advance } = newClockedSm();
    sm.push("a", false);
    sm.onResponse(RESPONSE);
    sm.push("尾巴", false); // 暂扣
    advance(400);
    const r = sm.push("", false);
    expect(r.shouldSend).toBe(true);
    if (r.shouldSend) expect(r.request.Message.Content).toBe("尾巴");
  });

  test("msUntilDue 反映剩余时间；无暂扣内容时为 null", () => {
    const { sm, advance } = newClockedSm();
    expect(sm.msUntilDue()).toBeNull(); // 还没发过
    sm.push("a", false);
    sm.onResponse(RESPONSE);
    expect(sm.msUntilDue()).toBeNull(); // 已全部送检，无尾巴
    sm.push("bb", false);
    expect(sm.msUntilDue()).toBe(400);
    advance(150);
    expect(sm.msUntilDue()).toBe(250);
    advance(1_000);
    expect(sm.msUntilDue()).toBe(0); // 不返回负数
  });
});
