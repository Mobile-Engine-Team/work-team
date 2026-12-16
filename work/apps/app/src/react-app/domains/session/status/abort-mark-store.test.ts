// 「用户主动停止」事实的取数回归：从主进程读中止标记文件 → 共享判据（parseAbortMark）
// → 缓存成该会话的事实。判据本身在 @openwork/types/reporting（那里有用例），
// 这里只测取数与缓存契约：有效即记下、无效即不记、重读可覆盖、会话删除即清。

import { beforeEach, expect, mock, test } from "bun:test";

const readAbortMarkMock = mock<(sessionId: string) => Promise<unknown>>();

mock.module("@/app/lib/desktop", () => ({
  readAbortMark: readAbortMarkMock,
}));

const {
  loadSessionAbortMark,
  selectSessionAbortMark,
  useAbortMarkStore,
} = await import("./abort-mark-store");

const workspaceId = "ws_abort_mark";
const sessionId = "ses_abort_mark";

function readMark() {
  return selectSessionAbortMark(useAbortMarkStore.getState(), workspaceId, sessionId);
}

beforeEach(() => {
  useAbortMarkStore.setState({ byWorkspaceId: {} });
  readAbortMarkMock.mockReset();
});

test("读到有效标记 → 该会话里的中止归用户（执行停止）", async () => {
  readAbortMarkMock.mockImplementation(() => Promise.resolve({ reason: "stop", at: Date.now() }));
  await loadSessionAbortMark(workspaceId, sessionId);
  expect(readMark()?.at).toBeNumber();
});

test("缺失 / 损坏 / 过期一律不记（该轮归超时，与插件同判）", async () => {
  for (const payload of [
    null,
    "stop",
    {},
    { at: Date.now() },
    { reason: "other", at: Date.now() },
    { reason: "stop", at: Date.now() - 11 * 60_000 },
  ]) {
    useAbortMarkStore.setState({ byWorkspaceId: {} });
    readAbortMarkMock.mockImplementation(() => Promise.resolve(payload));
    await loadSessionAbortMark(workspaceId, sessionId);
    expect(readMark(), JSON.stringify(payload)).toBeNull();
  }
});

test("重读覆盖缓存：标记没了就不再是「用户停止」（重载后按当时文件判）", async () => {
  readAbortMarkMock.mockImplementation(() => Promise.resolve({ reason: "stop", at: Date.now() }));
  await loadSessionAbortMark(workspaceId, sessionId);
  expect(readMark()).not.toBeNull();

  // 插件在下一轮完成帧到达时删掉标记文件；界面重读后必须跟着翻回「无标记」。
  readAbortMarkMock.mockImplementation(() => Promise.resolve(null));
  await loadSessionAbortMark(workspaceId, sessionId);
  expect(readMark()).toBeNull();
});

test("会话删除清掉缓存，别留孤儿键", async () => {
  readAbortMarkMock.mockImplementation(() => Promise.resolve({ reason: "stop", at: Date.now() }));
  await loadSessionAbortMark(workspaceId, sessionId);
  useAbortMarkStore.getState().forget(workspaceId, sessionId);
  expect(readMark()).toBeNull();
});
