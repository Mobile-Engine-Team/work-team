import { afterEach, describe, expect, test } from "bun:test";

import {
  clearPendingConfigItems,
  markPendingConfigItem,
  markPendingConfigItemFromTrigger,
  pendingConfigItemFromTrigger,
  pendingConfigItemNames,
  pendingConfigItemKey,
  resetPendingConfigItemsForTests,
  usePendingConfigItemsStore,
} from "./pending-config-items-store";

afterEach(() => {
  resetPendingConfigItemsForTests();
});

describe("待生效配置项标记（技能之外的重载原因）", () => {
  test("按项标记幂等，一次重载清空全部", () => {
    markPendingConfigItem("mcp", "connector-a");
    markPendingConfigItem("mcp", "connector-a");
    markPendingConfigItem("plugin", "plugin-b");
    expect(usePendingConfigItemsStore.getState().items).toEqual([
      pendingConfigItemKey("mcp", "connector-a"),
      pendingConfigItemKey("plugin", "plugin-b"),
    ]);

    clearPendingConfigItems();
    expect(usePendingConfigItemsStore.getState().items).toEqual([]);
  });

  test("清空是幂等的（空集合不产生新状态）", () => {
    clearPendingConfigItems();
    const before = usePendingConfigItemsStore.getState().items;
    clearPendingConfigItems();
    expect(usePendingConfigItemsStore.getState().items).toBe(before);
  });
});

describe("重载事件 → 按项键", () => {
  test("优先用 trigger.name", () => {
    expect(pendingConfigItemFromTrigger({ type: "mcp", name: "connector-a" }))
      .toEqual({ kind: "mcp", name: "connector-a" });
    expect(pendingConfigItemFromTrigger({ type: "plugin", name: "my-plugin", path: "/x/y.md" }))
      .toEqual({ kind: "plugin", name: "my-plugin" });
  });

  test("只有 path 时退回文件名（去掉扩展名）：专家/子代理事件就是这样", () => {
    expect(pendingConfigItemFromTrigger({ type: "agent", path: "/Users/me/ws/.opencode/agent/foo.md" }))
      .toEqual({ kind: "agent", name: "foo" });
    expect(pendingConfigItemFromTrigger({ type: "agent", path: "C:\\ws\\.opencode\\agent\\bar.md" }))
      .toEqual({ kind: "agent", name: "bar" });
  });

  test("缺 kind 或缺名字/路径时不产生键（宁可不标，也不标错）", () => {
    expect(pendingConfigItemFromTrigger({ type: "agent" })).toBeNull();
    expect(pendingConfigItemFromTrigger({ name: "x" })).toBeNull();
    expect(pendingConfigItemFromTrigger({ type: "  ", path: "/a/b.md" })).toBeNull();
  });
});

describe("markPendingConfigItemFromTrigger（唯一写入口，reload-coordinator 调用）", () => {
  test("按触发器写台账：MCP / 插件 / 连接器保存都走这里", () => {
    markPendingConfigItemFromTrigger({
      reason: "mcp",
      // 真实触发器的载荷还带 action 等字段，但写入口只读 type/name/path（见 store 实现）。
      trigger: { type: "mcp", name: "workday-calendar" },
    });
    markPendingConfigItemFromTrigger({
      reason: "plugins",
      trigger: { type: "plugin", name: "marketplace-pack" },
    });
    expect(usePendingConfigItemsStore.getState().items).toEqual([
      pendingConfigItemKey("mcp", "workday-calendar"),
      pendingConfigItemKey("plugin", "marketplace-pack"),
    ]);
  });

  test("触发器缺 type 时退回 reason，缺 name 时退回路径文件名", () => {
    markPendingConfigItemFromTrigger({ reason: "config" });
    markPendingConfigItemFromTrigger({
      reason: "agents",
      trigger: { path: "/ws/.opencode/agent/lead.md" },
    });
    // 只有 reason、没有名字/路径 → 不产生键；只剩「原因」不足以定位某一项。
    expect(usePendingConfigItemsStore.getState().items).toEqual([
      pendingConfigItemKey("agents", "lead"),
    ]);
  });

  test("pendingConfigItemNames 按类取项名（列表批量匹配用）", () => {
    markPendingConfigItem("mcp", "workday-calendar");
    markPendingConfigItem("agent", "dev-expert");
    markPendingConfigItem("plugin", "marketplace-pack");
    const items = usePendingConfigItemsStore.getState().items;

    expect([...pendingConfigItemNames(items, "mcp")]).toEqual(["workday-calendar"]);
    expect([...pendingConfigItemNames(items, "agent")]).toEqual(["dev-expert"]);
    expect([...pendingConfigItemNames(items, "skill")]).toEqual([]);
  });

  test("重复事件幂等，一次重载清空", () => {
    const event = { reason: "mcp", trigger: { type: "mcp", name: "srv" } };
    markPendingConfigItemFromTrigger(event);
    markPendingConfigItemFromTrigger(event);
    expect(usePendingConfigItemsStore.getState().items).toEqual([pendingConfigItemKey("mcp", "srv")]);

    clearPendingConfigItems();
    expect(usePendingConfigItemsStore.getState().items).toEqual([]);
  });
});

describe("按工作区归属的清除（未生效标识不该被别的工作区的重载清掉）", () => {
  test("带归属的项只由该工作区的重载清除；无归属项任何重载都清", () => {
    markPendingConfigItem("agent", "dev-expert", "ws_a");
    markPendingConfigItem("mcp", "srv-b");

    // 别的工作区重载：只清无归属项，ws_a 的专家项留着。
    clearPendingConfigItems("ws_b");
    expect(usePendingConfigItemsStore.getState().items).toEqual([
      pendingConfigItemKey("agent", "dev-expert"),
    ]);

    // ws_a 自己重载：清掉。
    clearPendingConfigItems("ws_a");
    expect(usePendingConfigItemsStore.getState().items).toEqual([]);
  });

  test("不带工作区的清除 = 全局重载，清全部", () => {
    markPendingConfigItem("agent", "dev-expert", "ws_a");
    markPendingConfigItem("mcp", "srv-b");
    clearPendingConfigItems();
    expect(usePendingConfigItemsStore.getState().items).toEqual([]);
  });

  test("重复标记同一项可以补上归属", () => {
    markPendingConfigItem("agent", "dev-expert");
    markPendingConfigItem("agent", "dev-expert", "ws_a");
    markPendingConfigItem("mcp", "srv-b");
    clearPendingConfigItems("ws_b");
    expect(usePendingConfigItemsStore.getState().items).toEqual([
      pendingConfigItemKey("agent", "dev-expert"),
    ]);
  });
});
