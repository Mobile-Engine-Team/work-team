import assert from "node:assert/strict";
import test from "node:test";

import { createWorkspaceNoticeQueue } from "../workspace-notices.mjs";
import { createWorkspaceCases } from "./workspace-cases.mjs";

const workspaceEntry = { id: "ws_1", name: "A", path: "/tmp/a", workspaceType: "local" };

function setup({ skip = [], withQueue = true } = {}) {
  const handle = createWorkspaceCases({
    readServerWorkspaceEntries: async (options = {}) => {
      for (const entry of skip) options.onSkip?.(entry);
      return [workspaceEntry];
    },
    readWorkspaceOpenworkConfig: async () => ({}),
    writeWorkspaceOpenworkConfig: async () => true,
    defaultWorkspaceOpenworkConfig: () => ({}),
    workspaceNotices: withQueue ? createWorkspaceNoticeQueue() : null,
  });
  return handle;
}

test("workspaceBootstrap 带回被过滤登记的提示，只下发一次", async () => {
  const handle = setup({ skip: [{ path: "/home/a/old-ws", reason: "occupied" }] });
  const list = await handle(null, "workspaceBootstrap", []);
  assert.equal(list.workspaces.length, 1);
  assert.deepEqual(list.notices, [{
    kind: "ignored-registration",
    count: 1,
    paths: ["/home/a/old-ws"],
  }]);
  // 刷新会重复读到同一批跳过项，但不再重复提示。
  const again = await handle(null, "workspaceBootstrap", []);
  assert.deepEqual(again.notices, []);
  assert.deepEqual(await handle(null, "workspaceTakeNotices", []), []);
});

test("没有登记被过滤时不产生提示", async () => {
  const handle = setup();
  const list = await handle(null, "workspaceBootstrap", []);
  assert.deepEqual(list.notices, []);
  assert.deepEqual(await handle(null, "workspaceTakeNotices", []), []);
});

test("未装配提示队列时 bootstrap 照常、takeNotices 返回空数组", async () => {
  const handle = setup({ skip: [{ path: "/home/a/old-ws", reason: "occupied" }], withQueue: false });
  const list = await handle(null, "workspaceBootstrap", []);
  assert.equal(list.workspaces.length, 1);
  assert.deepEqual(list.notices, []);
  assert.deepEqual(await handle(null, "workspaceTakeNotices", []), []);
});
