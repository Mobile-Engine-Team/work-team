import { expect, test } from "bun:test";
import type { UIMessage } from "ai";
import { getCompactionProgressReason, groupMessages, isCompactionMarker, isMessageGroup } from "@/components/chat/utils";
import { withDeliverableCards } from "../artifacts/deliverable-cards";
import { deriveRenderedSessionMessages } from "./session-render-state";

const user = (id: string, created: number): UIMessage => ({
  id, role: "user", parts: [{ type: "text", text: "继续读取测试文件" }], metadata: { opencode: { created } },
});
const marker: UIMessage = { id: "marker", role: "user", parts: [{ type: "data-compaction", data: { auto: true, overflow: true } }] };
const summary: UIMessage = {
  id: "summary", role: "assistant", parts: [{ type: "text", text: "内部摘要" }],
  metadata: { opencode: { summary: true, compacted: true, compactionParentID: marker.id, completed: 2000 } },
};
const reply: UIMessage = { id: "continued", role: "assistant", parts: [{ type: "text", text: "读取完成" }] };

function displayed(transcriptState: UIMessage[], backendFinalizer: boolean) {
  const rendered = deriveRenderedSessionMessages({ transcriptState });
  return groupMessages(withDeliverableCards(rendered, {
    runFinished: true, verifiedTargets: [], catalogTargets: [], backendFinalizer,
  }), "ready");
}

test("渲染过滤与交付物派生后仍能识别即时重放，保留原消息、完成横线和续接", () => {
  const transcript: UIMessage[] = [user("original", 1000), { id: "empty", role: "assistant", parts: [] }, marker, summary, user("replay", 2006), reply];
  const before = JSON.stringify(transcript);
  for (const backendFinalizer of [true, false]) {
    const items = displayed(transcript, backendFinalizer);
    expect(items.flatMap(item => "message" in item ? [item.message.id] : [])).toEqual(["original"]);
    expect(items.filter(isCompactionMarker).map(item => item.compaction.message.id)).toEqual(["summary"]);
    expect(items.filter(isMessageGroup).flatMap(item => item.messages.map(row => row.message.id))).toEqual(["continued"]);
  }
  expect(JSON.stringify(transcript)).toBe(before);
});

test("只含自动压缩标记的消息可供分组识别，但不生成用户气泡", () => {
  expect(deriveRenderedSessionMessages({ transcriptState: [marker] })).toEqual([marker]);
  expect(displayed([marker], true)).toEqual([]);
});

test("渲染链保留正常重复发送和证据不足的消息，空壳仍被过滤", () => {
  const original = user("original", 1000);
  for (const transcript of [[original, user("repeat", 1001)], [original, marker, summary, user("later", 4000)], [original, summary, user("unlinked", 2006)]]) {
    const items = displayed(transcript, true);
    expect(items.flatMap(item => "message" in item ? [item.message.id] : [])).toEqual(transcript.filter(message => message.role === "user" && message.id !== marker.id).map(message => message.id));
  }
  expect(deriveRenderedSessionMessages({ transcriptState: [{ id: "empty", role: "assistant", parts: [] }] })).toEqual([]);
});


test("无正文的压缩摘要经过完整渲染链后立即展示进行态，完成后切换为分隔标记", () => {
  const pending: UIMessage = {
    id: "pending-summary", role: "assistant", parts: [],
    metadata: { opencode: { summary: true, compactionParentID: marker.id, created: 2100 } },
  };
  const transcript = [user("original", 1000), marker, pending];
  const before = JSON.stringify(transcript);
  const rendered = deriveRenderedSessionMessages({ transcriptState: transcript });
  for (const backendFinalizer of [true, false]) {
    const messages = withDeliverableCards(rendered, {
      runFinished: false, verifiedTargets: [], catalogTargets: [], backendFinalizer,
    });
    expect(getCompactionProgressReason(messages, true)).toBe("auto");
    expect(groupMessages(messages, "streaming").filter(isCompactionMarker)).toEqual([]);
    expect(getCompactionProgressReason(messages, false)).toBeNull();
  }
  expect(JSON.stringify(transcript)).toBe(before);
  const completed: UIMessage = {
    ...pending, metadata: { opencode: { summary: true, compacted: true, compactionParentID: marker.id, completed: 2200 } },
  };
  const finished = deriveRenderedSessionMessages({ transcriptState: [transcript[0], marker, completed] });
  expect(getCompactionProgressReason(finished, true)).toBeNull();
  expect(groupMessages(finished, "streaming").filter(isCompactionMarker).map(item => item.compaction.message.id)).toEqual([pending.id]);
});
