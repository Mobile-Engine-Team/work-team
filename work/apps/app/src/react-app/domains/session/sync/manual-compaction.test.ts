import { groupMessages, isCompactionMarker } from "@/components/chat/utils";
import { opencodeMessageMetadata } from "./opencode-message-metadata";
import { expect, test } from "bun:test";
import type { AssistantMessage, CompactionPart, UserMessage } from "@opencode-ai/sdk/v2/client";
import { t } from "@/i18n";
import { toUIParts } from "./part-mapper";
import { messagesToUIMessages } from "./usechat-adapter";

const manual: CompactionPart = {
  id: "prt_compact", sessionID: "ses_compact", messageID: "msg_compact",
  type: "compaction", auto: false,
};

test("手动压缩指令实时与快照一致，自动压缩不伪造用户指令", () => {
  const live = toUIParts(manual);
  const snapshot = messagesToUIMessages([{
    info: {
      id: manual.messageID, sessionID: manual.sessionID, role: "user",
      time: { created: 100 }, agent: "mobilework",
      model: { providerID: "p", modelID: "m" },
    },
    parts: [manual],
  }]);
  expect(snapshot[0].parts).toEqual(live);
  expect(live).toEqual([{
    type: "text", text: t("context_usage.command_label"), state: "done",
    providerMetadata: { opencode: { partId: manual.id, manualCompaction: true } },
  }]);
  const automatic = { ...manual, auto: true, overflow: true };
  const automaticParts = toUIParts(automatic);
  expect(automaticParts).toEqual([{ type: "data-compaction", id: manual.id, data: { auto: true, overflow: true } }]);
  const automaticSnapshot = messagesToUIMessages([{ info: { id: manual.messageID, sessionID: manual.sessionID, role: "user", time: { created: 100 }, agent: "mobilework", model: { providerID: "p", modelID: "m" } }, parts: [automatic] }]);
  expect(automaticSnapshot[0].parts).toEqual(automaticParts);
  expect(groupMessages(automaticSnapshot, "ready")).toEqual([]);
  expect(manual.type).toBe("compaction");
  expect("text" in manual).toBe(false);
});

test("完成摘要保留父请求身份，快照恢复能区分手动卡片与自动分隔线", () => {
  const userInfo: UserMessage = {
      id: manual.messageID, sessionID: manual.sessionID, role: "user",
      time: { created: 100 }, agent: "mobilework",
      model: { providerID: "p", modelID: "m" },
  };
  const user = { info: userInfo, parts: [manual] };
  const info: AssistantMessage = {
    id: "summary", parentID: manual.messageID, sessionID: manual.sessionID, role: "assistant",
    time: { created: 200, completed: 300 }, agent: "compaction", mode: "build",
    modelID: "m", providerID: "p", path: { cwd: "/w", root: "/w" }, cost: 0,
    tokens: { input: 10, output: 2, reasoning: 0, cache: { read: 0, write: 0 } },
    summary: true, finish: "stop",
  };
  for (const auto of [false, true]) {
    const snapshot = messagesToUIMessages([{ ...user, parts: [{ ...manual, auto }] }, { info, parts: [] }]);
    expect(snapshot.find(message => message.id === info.id)?.metadata).toEqual(opencodeMessageMetadata(info));
    const markers = groupMessages(snapshot, "ready").filter(isCompactionMarker);
    expect(markers).toHaveLength(1);
    expect(markers[0].mode).toBe(auto ? "auto" : "manual");
  }
});
