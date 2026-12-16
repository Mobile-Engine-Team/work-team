// 钉住输入面拒答气泡的「切走再回来、重开应用仍在」。
//
// 这条行为完全靠本地记录撑着——引擎存不下这个气泡（只有发用户消息和读消息，没有
// 「写一条助手消息但不触发生成」的接口）。所以快照重建必须能把它还原回来，否则
// 用户只看到自己的消息石沉大海，比拦截本身更让人困惑。

import { expect, test, describe, beforeEach, afterEach } from "bun:test";
import { installLocalStorageMock, type MockHandle } from "../../../../test/helpers/mock-window";
import type { UIMessage } from "ai";
import {
  appendMafRefusalBubble,
  applyMafBlockedParts,
  clearMafFilterFailure,
  clearMafRefusals,
  hasMafFilterFailure,
  markMafFilterFailure,
  readMafBlockedParts,
  readMafRefusals,
  recordMafBlockedPart,
  recordMafRefusal,
  withPersistedRefusals,
} from "./maf-refusal-store";

const WS = "ws1";
const S1 = "sess1";

let windowMock: MockHandle;

beforeEach(() => {
  windowMock = installLocalStorageMock();
});

afterEach(() => {
  windowMock.restore();
});

function userMessage(id: string): UIMessage {
  return { id, role: "user", parts: [{ type: "text", text: "hi" }] };
}

describe("maf-refusal-store", () => {

  test("记录后能读回", () => {
    recordMafRefusal(WS, S1, "msg1", "refusal");
    expect(readMafRefusals(WS, S1)).toEqual([{ afterMessageId: "msg1", kind: "refusal" }]);
  });

  test("同一条用户消息重复记录时覆盖，不叠加", () => {
    recordMafRefusal(WS, S1, "msg1", "refusal");
    recordMafRefusal(WS, S1, "msg1", "degraded");
    const entries = readMafRefusals(WS, S1);
    expect(entries).toHaveLength(1);
    expect(entries[0]?.kind).toBe("degraded");
  });

  test("会话之间互不串", () => {
    recordMafRefusal(WS, S1, "msg1", "refusal");
    recordMafRefusal(WS, "sess2", "msg2", "refusal");
    expect(readMafRefusals(WS, S1)).toHaveLength(1);
    expect(readMafRefusals(WS, "sess2")).toHaveLength(1);
  });

  test("清理后不再读到", () => {
    recordMafRefusal(WS, S1, "msg1", "refusal");
    clearMafRefusals(WS, S1);
    expect(readMafRefusals(WS, S1)).toEqual([]);
  });

  test("单会话记录数封顶，丢最旧的", () => {
    for (let i = 0; i < 25; i++) recordMafRefusal(WS, S1, `msg${i}`, "refusal");
    const entries = readMafRefusals(WS, S1);
    expect(entries).toHaveLength(20);
    expect(entries[0]?.afterMessageId).toBe("msg5");
    expect(entries.at(-1)?.afterMessageId).toBe("msg24");
  });

  test("坏数据当作没有记录，而不是让会话打不开", () => {
    (globalThis as { window?: { localStorage: { setItem: (k: string, v: string) => void } } })
      .window?.localStorage.setItem(`mobilework.maf.refusals.${WS}`, "{ not json");
    expect(readMafRefusals(WS, S1)).toEqual([]);
  });
});

describe("appendMafRefusalBubble", () => {

  test("气泡插在被拦那条用户消息之后，而不是末尾", () => {
    const messages = [userMessage("a"), userMessage("b"), userMessage("c")];
    const out = appendMafRefusalBubble(messages, "a", "refusal");
    expect(out).toHaveLength(4);
    expect(out[0]?.id).toBe("a");
    expect(out[1]?.role).toBe("assistant");
    expect(out[2]?.id).toBe("b");
  });

  test("重复并入同一条记录不会产生两个气泡", () => {
    const once = appendMafRefusalBubble([userMessage("a")], "a", "refusal");
    const twice = appendMafRefusalBubble(once, "a", "refusal");
    expect(twice).toHaveLength(2);
  });

  test("产出的是普通助手文本气泡（非错误样式）", () => {
    const out = appendMafRefusalBubble([userMessage("a")], "a", "refusal");
    const bubble = out[1];
    expect(bubble?.role).toBe("assistant");
    expect(bubble?.parts[0]?.type).toBe("text");
  });
});

describe("withPersistedRefusals", () => {

  // 这条就是「切走再切回 / 重开应用」：快照里只有用户消息，气泡靠本地记录补回来。
  test("快照重建时还原气泡", () => {
    recordMafRefusal(WS, S1, "a", "refusal");
    const out = withPersistedRefusals(WS, S1, [userMessage("a")]);
    expect(out).toHaveLength(2);
    expect(out[1]?.role).toBe("assistant");
  });

  test("锚点消息已不在（revert/删除）时不凭空造气泡", () => {
    recordMafRefusal(WS, S1, "gone", "refusal");
    const out = withPersistedRefusals(WS, S1, [userMessage("a")]);
    expect(out).toHaveLength(1);
  });

  test("没有记录时原样返回", () => {
    const messages = [userMessage("a")];
    expect(withPersistedRefusals(WS, S1, messages)).toBe(messages);
  });

  test("还原与实时写入收敛到同一条，不会重复", () => {
    recordMafRefusal(WS, S1, "a", "refusal");
    const live = appendMafRefusalBubble([userMessage("a")], "a", "refusal");
    expect(withPersistedRefusals(WS, S1, live)).toHaveLength(2);
  });
});

/** 带稳定 partId 的助手消息，形状与 messagesToUIMessages 的产出一致。 */
function assistantMessage(id: string, partId: string, text: string, reasoning = false): UIMessage {
  return {
    id,
    role: "assistant",
    parts: [{
      type: reasoning ? "reasoning" : "text",
      text,
      state: "done",
      providerMetadata: { opencode: { partId } },
    }],
  } as UIMessage;
}

const REVEALED = "毒品是指被国家规定管制的、能够使人形成瘾癖的麻醉药品和精神药品。";
// 服务端存的是模型已生成的全部——gate 只在渲染层，拦不住 opencode 落库。
const SERVER_TEXT = `${REVEALED}如：海洛因、吗啡、大麻、可卡因、罂粟壳等，以及冰毒、摇头丸、氯胺酮等。`;

describe("applyMafBlockedParts", () => {

  // 这是本组最重要的一条：它同时是安全不变量。
  // 快照里那份含未审尾巴的原文必须被截回，不能因为「服务端那份更长」而胜出。
  test("服务端原文被强行截回已揭示长度，未审内容不泄露", () => {
    recordMafBlockedPart(WS, S1, {
      messageId: "m1", partId: "p1", reasoning: false, revealedLength: REVEALED.length,
    });
    const out = applyMafBlockedParts(WS, S1, [assistantMessage("m1", "p1", SERVER_TEXT)]);
    const text = (out[0]!.parts[0] as { text: string }).text;
    expect(text).toBe(REVEALED);
    expect(text).not.toContain("海洛因");
    expect(text).not.toContain("氯胺酮");
  });

  // 正文截到空后整条消息不含可渲染内容，会被 messageHasRenderableContent 过滤掉，
  // 屏幕上只剩提示气泡——正是「一个字都没揭示就被拦」该有的样子。
  test("一个字都没揭示时正文截空，提示仍作为独立消息给出", () => {
    recordMafBlockedPart(WS, S1, {
      messageId: "m1", partId: "p1", reasoning: false, revealedLength: 0,
    });
    const out = applyMafBlockedParts(WS, S1, [assistantMessage("m1", "p1", SERVER_TEXT)]);
    expect((out[0]!.parts[0] as { text: string }).text).toBe("");
    expect(out).toHaveLength(2);
    expect(out[1]!.id.startsWith("maf-notice:")).toBe(true);
  });

  test("提示是独立一条消息，不拼进正文", () => {
    recordMafBlockedPart(WS, S1, {
      messageId: "m1", partId: "p1", reasoning: false, revealedLength: REVEALED.length,
    });
    const out = applyMafBlockedParts(WS, S1, [assistantMessage("m1", "p1", SERVER_TEXT)]);
    // 正文只剩已揭示部分，不含任何提示语
    expect((out[0]!.parts[0] as { text: string }).text).toBe(REVEALED);
    // 提示另起一条，紧跟在被拦消息之后
    expect(out).toHaveLength(2);
    expect(out[1]!.id).toBe("maf-notice:m1");
    expect((out[1]!.parts[0] as { text: string }).text.length).toBeGreaterThan(0);
  });

  test("重复应用不会插出两条提示", () => {
    recordMafBlockedPart(WS, S1, {
      messageId: "m1", partId: "p1", reasoning: false, revealedLength: 4,
    });
    const once = applyMafBlockedParts(WS, S1, [assistantMessage("m1", "p1", SERVER_TEXT)]);
    const twice = applyMafBlockedParts(WS, S1, once);
    expect(twice).toHaveLength(2);
  });

  // 思维链与正文 part 的 id 可能重名，类别必须一起比对。
  test("只改记录里那一类 part，不误伤同 id 的另一类", () => {
    recordMafBlockedPart(WS, S1, {
      messageId: "m1", partId: "p1", reasoning: true, revealedLength: 4,
    });
    const out = applyMafBlockedParts(WS, S1, [assistantMessage("m1", "p1", SERVER_TEXT, false)]);
    expect((out[0]!.parts[0] as { text: string }).text).toBe(SERVER_TEXT);
  });

  test("没有记录时原样返回", () => {
    const messages = [assistantMessage("m1", "p1", SERVER_TEXT)];
    expect(applyMafBlockedParts(WS, S1, messages)).toBe(messages);
  });

  test("记录指向不存在的消息时不报错也不改动", () => {
    recordMafBlockedPart(WS, S1, {
      messageId: "gone", partId: "p9", reasoning: false, revealedLength: 3,
    });
    const out = applyMafBlockedParts(WS, S1, [assistantMessage("m1", "p1", SERVER_TEXT)]);
    expect((out[0]!.parts[0] as { text: string }).text).toBe(SERVER_TEXT);
  });

  test("同一 part 重复记录时覆盖，不叠加", () => {
    const base = { messageId: "m1", partId: "p1", reasoning: false };
    recordMafBlockedPart(WS, S1, { ...base, revealedLength: 5 });
    recordMafBlockedPart(WS, S1, { ...base, revealedLength: 9 });
    const entries = readMafBlockedParts(WS, S1);
    expect(entries).toHaveLength(1);
    expect(entries[0]?.revealedLength).toBe(9);
  });

  test("会话删除时两类记录一起清", () => {
    recordMafRefusal(WS, S1, "u1", "refusal");
    recordMafBlockedPart(WS, S1, { messageId: "m1", partId: "p1", reasoning: false, revealedLength: 3 });
    clearMafRefusals(WS, S1);
    expect(readMafRefusals(WS, S1)).toEqual([]);
    expect(readMafBlockedParts(WS, S1)).toEqual([]);
    expect(hasMafFilterFailure(WS, S1)).toBe(false);
  });
});

describe("maf filter-failure 持久标记", () => {
  test("recordMafRefusal 会打上执行失败标记", () => {
    recordMafRefusal(WS, S1, "msg1", "degraded");
    expect(hasMafFilterFailure(WS, S1)).toBe(true);
  });

  test("清除后不再算失败，即便拒答气泡记录仍在", () => {
    recordMafRefusal(WS, S1, "msg1", "refusal");
    clearMafFilterFailure(WS, S1);
    expect(readMafRefusals(WS, S1)).toHaveLength(1);
    expect(hasMafFilterFailure(WS, S1)).toBe(false);
  });

  test("显式 mark / clear", () => {
    markMafFilterFailure(WS, S1);
    expect(hasMafFilterFailure(WS, S1)).toBe(true);
    clearMafFilterFailure(WS, S1);
    expect(hasMafFilterFailure(WS, S1)).toBe(false);
  });
});
