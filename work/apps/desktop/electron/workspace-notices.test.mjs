import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { createWorkspaceNoticeQueue } from "./workspace-notices.mjs";

describe("workspace notice queue", () => {
  it("聚合成一条提示并去重同一路径", () => {
    const queue = createWorkspaceNoticeQueue();
    queue.addIgnoredRegistration({ path: "/home/a/old-ws", reason: "not-owned" });
    queue.addIgnoredRegistration({ path: "/home/a/old-ws", reason: "not-owned" });
    queue.addIgnoredRegistration({ path: "/home/a/dangling", reason: "unresolvable" });
    assert.deepEqual(queue.drain(), [{
      kind: "ignored-registration",
      count: 2,
      paths: ["/home/a/old-ws", "/home/a/dangling"],
    }]);
  });

  it("drain 之后清空，不会每次刷新都重复提示", () => {
    const queue = createWorkspaceNoticeQueue();
    queue.addIgnoredRegistration({ path: "/home/a/old-ws", reason: "not-owned" });
    queue.addLegacyClaim({ itemCount: 3 });
    assert.equal(queue.drain().length, 2);
    assert.deepEqual(queue.drain(), []);
  });

  it("忽略空路径与没有内容的领取，避免噪音提示", () => {
    const queue = createWorkspaceNoticeQueue();
    queue.addIgnoredRegistration({ path: "   ", reason: "not-owned" });
    queue.addLegacyClaim({ itemCount: 0 });
    assert.deepEqual(queue.drain(), []);
  });

  it("条数封顶后不再增长（提示里不塞一长串路径）", () => {
    const queue = createWorkspaceNoticeQueue({ maxPaths: 2 });
    for (const name of ["a", "b", "c"]) queue.addIgnoredRegistration({ path: `/home/${name}`, reason: "x" });
    const [notice] = queue.drain();
    assert.equal(notice.kind, "ignored-registration");
    assert.equal(notice.count, 2);
  });
});

describe("刷新重复上报", () => {
  it("同一路径只提示一次，不随每次列表刷新重复弹", () => {
    const queue = createWorkspaceNoticeQueue();
    queue.addIgnoredRegistration({ path: "/home/a/old-ws", reason: "occupied" });
    assert.equal(queue.drain().length, 1);
    // 下一次 refresh 会再次读到同一批跳过项：已在本次进程里提示过，不再入队。
    queue.addIgnoredRegistration({ path: "/home/a/old-ws", reason: "occupied" });
    assert.deepEqual(queue.drain(), []);
  });
});
