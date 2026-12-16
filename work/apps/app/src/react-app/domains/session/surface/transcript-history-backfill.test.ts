import { expect, test } from "bun:test";

import type { OpenworkSessionMessage } from "@/app/lib/openwork-server";

import {
  classifyTranscriptHistoryFailure,
  HISTORY_AUTO_WINDOW,
  HISTORY_HARD_WINDOW,
  initialTranscriptHistoryState,
  isRawMessageCursorOlder,
  isShortHistoryPage,
  nextHistoryWindowSize,
  oldestRawMessageCursor,
  rawMessageCursor,
  selectOlderRawMessages,
} from "./transcript-history-backfill";

type RawPart = OpenworkSessionMessage["parts"][number];

function rawMessage(id: string, created: number, text?: string): OpenworkSessionMessage {
  return {
    info: { id, time: { created } },
    parts: text === undefined ? [] : [{ id: `prt-${id}`, messageID: id, sessionID: "ses-test", type: "text", text } as RawPart],
  } as unknown as OpenworkSessionMessage;
}

test("游标取创建时间 + 消息 ID，严格更旧按复合游标比较", () => {
  expect(rawMessageCursor(rawMessage("msg-b", 200))).toEqual({ created: 200, id: "msg-b" });
  expect(isRawMessageCursorOlder({ created: 100, id: "z" }, { created: 200, id: "a" })).toBe(true);
  expect(isRawMessageCursorOlder({ created: 200, id: "a" }, { created: 200, id: "b" })).toBe(true);
  expect(isRawMessageCursorOlder({ created: 200, id: "b" }, { created: 200, id: "b" })).toBe(false);
  expect(isRawMessageCursorOlder({ created: 201, id: "a" }, { created: 200, id: "b" })).toBe(false);
  // 契约：输入按时间升序（快照/消息页均升序返回），最旧一条就是首项
  expect(oldestRawMessageCursor([rawMessage("msg-1", 100), rawMessage("msg-2", 200)])).toEqual({ created: 100, id: "msg-1" });
});

test("窗口扩展只取严格更早于游标的消息（游标在页内时按位置切分）", () => {
  const items = [rawMessage("msg-1", 100), rawMessage("msg-2", 200), rawMessage("msg-3", 300, "内容")];
  const older = selectOlderRawMessages(items, { created: 300, id: "msg-3" });
  expect(older.map((item) => item.info.id)).toEqual(["msg-1", "msg-2"]);
  // 游标就是最旧消息：没有可合并的更早内容
  expect(selectOlderRawMessages(items, { created: 100, id: "msg-1" })).toEqual([]);
});

test("游标不在页内时退回复合游标比较", () => {
  const items = [rawMessage("msg-a", 100), rawMessage("msg-b", 300), rawMessage("msg-c", 400)];
  const older = selectOlderRawMessages(items, { created: 300, id: "msg-hidden" });
  // 同毫秒按 ID 兜底排序：msg-b 早于 msg-hidden，msg-c 在其后
  expect(older.map((item) => item.info.id)).toEqual(["msg-a", "msg-b"]);
});

test("返回条数不足请求窗口即历史穷尽；窗口阶梯 140→4096→16384→封顶", () => {
  expect(isShortHistoryPage(139, 140)).toBe(true);
  expect(isShortHistoryPage(140, 140)).toBe(false);
  expect(nextHistoryWindowSize(140)).toBe(HISTORY_AUTO_WINDOW);
  expect(nextHistoryWindowSize(HISTORY_AUTO_WINDOW)).toBe(HISTORY_HARD_WINDOW);
  expect(nextHistoryWindowSize(HISTORY_HARD_WINDOW)).toBeNull();
  expect(initialTranscriptHistoryState(140)).toEqual({
    exhaustion: "unknown",
    loading: false,
    failure: "none",
    capped: false,
    loadedWindow: 140,
    hasSeenRawMessages: false,
  });
});

test("补全失败分类：路由级 404 视为能力缺失，业务 404/其余可重试", () => {
  expect(classifyTranscriptHistoryFailure({ status: 404 })).toBe("unsupported");
  expect(classifyTranscriptHistoryFailure({ status: 404, causeCode: "not_found" })).toBe("unsupported");
  expect(classifyTranscriptHistoryFailure({ status: 404, causeCode: "request_failed" })).toBe("unsupported");
  expect(classifyTranscriptHistoryFailure({ status: 404, causeCode: "session_not_found" })).toBe("retryable");
  expect(classifyTranscriptHistoryFailure({ status: 404, causeCode: "route_not_found" })).toBe("retryable");
  expect(classifyTranscriptHistoryFailure({ status: 404, causeCode: "workspace_not_found" })).toBe("retryable");
  expect(classifyTranscriptHistoryFailure({ status: 500 })).toBe("retryable");
  expect(classifyTranscriptHistoryFailure(new Error("boom"))).toBe("retryable");
  expect(classifyTranscriptHistoryFailure(undefined)).toBe("retryable");
});
